import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { createFolderStore } from '../src/folders.ts';
import { createFileRepository, createFileService } from '../src/files.ts';
import { createFileStorage, STORAGE_BUCKET } from '../src/storage.ts';

const pool = createPool();
const storage = createFileStorage();
const keys = new Set();
const rootId = randomUUID();
const childId = randomUUID();
const rootName = `delete-tree-${randomUUID()}`;
const childName = `child-${randomUUID()}`;
const names = new Map([
  [`root-${randomUUID()}.txt`, rootId],
  [`nested-${randomUUID()}.txt`, childId],
  [`outside-${randomUUID()}.txt`, null],
]);
let removalsBeforeFailure = 1;
let pauseNextRemoval;
const trackedStorage = {
  upload: async (key, data, mimeType) => {
    keys.add(key);
    await storage.upload(key, data, mimeType);
  },
  download: (key) => storage.download(key),
  remove: async (key) => {
    if (pauseNextRemoval) {
      const pause = pauseNextRemoval;
      pauseNextRemoval = undefined;
      pause.started();
      await pause.gate;
    }
    await storage.remove(key);
    if (removalsBeforeFailure === 0) {
      removalsBeforeFailure = null;
      throw new Error('Simulated lost storage response.');
    }
    if (removalsBeforeFailure !== null) removalsBeforeFailure--;
  },
};
const server = createApp(
  createFolderStore(pool, trackedStorage),
  createFileService(createFileRepository(pool), trackedStorage),
).listen(0, '127.0.0.1');

async function state(key) {
  const result = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM public.files WHERE storage_key = $1) AS metadata,
            EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = $2 AND name = $1) AS object`,
    [key, STORAGE_BUCKET],
  );
  return result.rows[0];
}

try {
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  await pool.query('INSERT INTO public.folders (id, name) VALUES ($1, $2)', [rootId, rootName]);
  await pool.query('INSERT INTO public.folders (id, parent_id, name) VALUES ($1, $2, $3)', [childId, rootId, childName]);
  const files = [];
  for (const [name, folderId] of names) {
    const body = new FormData();
    body.append('name', name);
    body.append('folderId', folderId ?? '');
    body.append('file', new Blob(['temporary folder deletion test'], { type: 'text/plain' }), 'upload');
    const response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body });
    assert.equal(response.status, 201, `Test upload failed: ${await response.clone().text()}`);
    const file = await response.json();
    assert.ok(keys.has(file.id));
    files.push(file);
  }
  const [rootFile, nestedFile, outsideFile] = files;
  assert.deepEqual(await state(rootFile.id), { metadata: true, object: true });
  assert.deepEqual(await state(nestedFile.id), { metadata: true, object: true });

  let response = await fetch(`${baseUrl}/api/folders/${rootId}`, { method: 'DELETE' });
  assert.equal(response.status, 502);
  assert.deepEqual(await state(rootFile.id), { metadata: true, object: false });
  assert.deepEqual(await state(nestedFile.id), { metadata: true, object: false });
  assert.deepEqual(await state(outsideFile.id), { metadata: true, object: true });

  let release;
  let started;
  const gate = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { started = resolve; });
  pauseNextRemoval = { gate, started };
  const deletion = fetch(`${baseUrl}/api/folders/${rootId}`, { method: 'DELETE' });
  try {
    await Promise.race([
      waiting,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Folder deletion did not reach Storage.')), 10000)),
    ]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '250ms'");
      await assert.rejects(
        () => client.query('UPDATE public.files SET name = $1 WHERE id = $2', [`locked-${randomUUID()}.txt`, rootFile.id]),
        (error) => error.code === '55P03',
      );
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '250ms'");
      await assert.rejects(
        () => client.query(
          `INSERT INTO public.files (id, folder_id, name, storage_key, size_bytes)
           VALUES ($1, $2, $3, $4, 0)`,
          [randomUUID(), childId, `locked-${randomUUID()}.txt`, randomUUID()],
        ),
        (error) => error.code === '55P03',
      );
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  } finally {
    release();
  }
  response = await deletion;
  assert.equal(response.status, 200);
  assert.deepEqual(await state(rootFile.id), { metadata: false, object: false });
  assert.deepEqual(await state(nestedFile.id), { metadata: false, object: false });
  assert.deepEqual(await state(outsideFile.id), { metadata: true, object: true });
  response = await fetch(`${baseUrl}/api/files/${outsideFile.id}/download`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'temporary folder deletion test');
  response = await fetch(`${baseUrl}/api/folders/${childId}`);
  assert.equal(response.status, 404);
  console.log('Hosted recursive deletion, retry, and concurrent edit checks passed.');
} finally {
  try {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } finally {
    try {
      const failures = [];
      for (const key of keys) {
        try {
          const records = await pool.query(
            'SELECT id::text, name, folder_id::text AS "folderId" FROM public.files WHERE storage_key = $1',
            [key],
          );
          if (records.rows.some((row) => row.id !== key || !names.has(row.name) || names.get(row.name) !== row.folderId)) {
            throw new Error('Temporary object is referenced by an unexpected record.');
          }
          await storage.remove(key);
          if (records.rows.length > 0) {
            const record = records.rows[0];
            await pool.query(
              `DELETE FROM public.files WHERE id = $1::uuid AND storage_key = $1::text
               AND name = $2 AND folder_id IS NOT DISTINCT FROM $3::uuid`,
              [key, record.name, record.folderId],
            );
          }
          assert.deepEqual(await state(key), { metadata: false, object: false });
        } catch (error) {
          failures.push(new Error(`Cleanup failed for temporary object ${key}.`, { cause: error }));
        }
      }
      for (const [id, name, parentId] of [[childId, childName, rootId], [rootId, rootName, null]]) {
        try {
          await pool.query(
            `DELETE FROM public.folders folder
             WHERE id = $1 AND name = $2 AND parent_id IS NOT DISTINCT FROM $3::uuid
               AND NOT EXISTS (SELECT 1 FROM public.folders child WHERE child.parent_id = folder.id)
               AND NOT EXISTS (SELECT 1 FROM public.files file WHERE file.folder_id = folder.id)`,
            [id, name, parentId],
          );
          const remaining = await pool.query('SELECT 1 FROM public.folders WHERE id = $1', [id]);
          assert.equal(remaining.rowCount, 0);
        } catch (error) {
          failures.push(new Error(`Cleanup failed for temporary folder ${id}.`, { cause: error }));
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Manual reconciliation is required.');
      console.log('Temporary folders, records, and Storage objects removed and verified.');
    } finally {
      await pool.end();
    }
  }
}
