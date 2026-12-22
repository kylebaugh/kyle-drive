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
let simulateLostResponse = true;
const trackedStorage = {
  upload: async (key, data, mimeType) => {
    keys.add(key);
    await storage.upload(key, data, mimeType);
  },
  download: (key) => storage.download(key),
  remove: async (key) => {
    await storage.remove(key);
    if (simulateLostResponse) {
      simulateLostResponse = false;
      throw new Error('Simulated lost storage response.');
    }
  },
};
const name = `delete-smoke-${randomUUID()}.txt`;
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
  const body = new FormData();
  body.append('name', name);
  body.append('folderId', '');
  body.append('file', new Blob(['temporary deletion test'], { type: 'text/plain' }), 'upload');
  let response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body });
  assert.equal(response.status, 201, `Test upload failed: ${await response.clone().text()}`);
  const file = await response.json();
  assert.ok(keys.has(file.id));
  assert.deepEqual(await state(file.id), { metadata: true, object: true });

  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 502);
  assert.deepEqual(await state(file.id), { metadata: true, object: false });

  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.deepEqual(await state(file.id), { metadata: false, object: false });
  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 404);
  console.log('Hosted file deletion and retry checks passed.');
} finally {
  try {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } finally {
    try {
      const failures = [];
      for (const key of keys) {
        try {
          const records = await pool.query(
            'SELECT id::text, name FROM public.files WHERE storage_key = $1',
            [key],
          );
          if (records.rows.some((row) => row.id !== key || row.name !== name)) {
            throw new Error('Temporary object is referenced by an unexpected record.');
          }
          await storage.remove(key);
          await pool.query(
            'DELETE FROM public.files WHERE id = $1::uuid AND storage_key = $1::text AND name = $2',
            [key, name],
          );
          assert.deepEqual(await state(key), { metadata: false, object: false });
        } catch (error) {
          failures.push(new Error(`Cleanup failed for temporary object ${key}.`, { cause: error }));
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Manual reconciliation is required.');
      console.log('Temporary database record and Storage object removed and verified.');
    } finally {
      await pool.end();
    }
  }
}
