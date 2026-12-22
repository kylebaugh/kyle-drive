import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { createFolderStore, createRootFolders } from '../src/folders.ts';
import { createFileRepository, createFileService } from '../src/files.ts';

const pool = createPool();
const client = await pool.connect();
let server;
let inTransaction = false;

try {
  await client.query('BEGIN');
  inTransaction = true;
  const testPool = {
    query: (...args) => client.query(...args),
    connect: async () => ({
      query: async (sql, ...args) => {
        if (sql === 'BEGIN') return client.query('SAVEPOINT folder_operation');
        if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT folder_operation');
        if (sql === 'ROLLBACK') {
          await client.query('ROLLBACK TO SAVEPOINT folder_operation');
          return client.query('RELEASE SAVEPOINT folder_operation');
        }
        return client.query(sql, ...args);
      },
      release: () => {},
    }),
  };
  const repository = createFileRepository(testPool);
  const storageObjects = new Map();
  let failNextRemoval = false;
  let removalsBeforeFailure = null;
  const testStorage = {
    upload: async (key, data) => { storageObjects.set(key, data); },
    download: async (key) => {
      if (!storageObjects.has(key)) throw new Error('Missing test object.');
      return storageObjects.get(key);
    },
    remove: async (key) => {
      if (failNextRemoval) {
        failNextRemoval = false;
        throw new Error('temporary storage failure');
      }
      if (removalsBeforeFailure !== null) {
        if (removalsBeforeFailure === 0) {
          removalsBeforeFailure = null;
          throw new Error('temporary storage failure');
        }
        removalsBeforeFailure--;
      }
      storageObjects.delete(key);
    },
  };
  const fileService = createFileService({
    ...repository,
    create: async (...args) => {
      await client.query('SAVEPOINT file_metadata');
      try {
        const result = await repository.create(...args);
        await client.query('RELEASE SAVEPOINT file_metadata');
        return result;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT file_metadata');
        await client.query('RELEASE SAVEPOINT file_metadata');
        throw error;
      }
    },
    update: async (...args) => {
      await client.query('SAVEPOINT file_metadata');
      try {
        const result = await repository.update(...args);
        await client.query('RELEASE SAVEPOINT file_metadata');
        return result;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT file_metadata');
        await client.query('RELEASE SAVEPOINT file_metadata');
        throw error;
      }
    },
  }, testStorage);
  server = createApp(createFolderStore(testPool, testStorage), fileService).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const name = `integration-${randomUUID()}`;

  async function createFolder(folderName, parentId) {
    return fetch(`${baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: folderName, parentId }),
    });
  }

  let response = await createFolder(name, null);
  assert.equal(response.status, 201);
  const parent = await response.json();

  response = await createFolder(name, parent.id);
  assert.equal(response.status, 201);
  const child = await response.json();
  response = await createFolder('Nested', child.id);
  assert.equal(response.status, 201);
  const grandchild = await response.json();
  response = await createFolder(`destination-${randomUUID()}`, null);
  assert.equal(response.status, 201);
  const destination = await response.json();

  const seedName = `seed-${randomUUID()}`;
  const nestedSeedName = `seed-${randomUUID()}`;
  response = await createFolder(seedName, null);
  assert.equal(response.status, 201);
  response = await createFolder(nestedSeedName, parent.id);
  assert.equal(response.status, 201);
  assert.deepEqual(await createRootFolders(testPool, [seedName, nestedSeedName]), [nestedSeedName]);
  assert.deepEqual(await createRootFolders(testPool, [seedName, nestedSeedName]), []);
  const seeded = await client.query('SELECT parent_id FROM public.folders WHERE name = $1', [nestedSeedName]);
  assert.equal(seeded.rowCount, 2);
  assert.equal(seeded.rows.some((row) => row.parent_id === null), true);
  assert.equal(seeded.rows.some((row) => row.parent_id === parent.id), true);

  response = await fetch(`${baseUrl}/api/folders/${child.id}`);
  assert.equal(response.status, 200);
  const contents = await response.json();
  assert.deepEqual(contents.breadcrumbs.map((item) => item.id), [parent.id, child.id]);
  assert.equal(contents.folders[0].id, grandchild.id);

  response = await fetch(`${baseUrl}/api/folders/${parent.id}`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).folders[0].id, child.id);

  await client.query('SAVEPOINT before_conflict');
  response = await createFolder(name, null);
  assert.equal(response.status, 409);
  await client.query('ROLLBACK TO SAVEPOINT before_conflict');

  await client.query('SAVEPOINT before_missing_parent');
  response = await createFolder(name, randomUUID());
  assert.equal(response.status, 404);
  await client.query('ROLLBACK TO SAVEPOINT before_missing_parent');

  async function updateFolder(id, changes) {
    return fetch(`${baseUrl}/api/folders/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }

  response = await updateFolder(child.id, { parentId: grandchild.id });
  assert.equal(response.status, 409);
  response = await updateFolder(child.id, { parentId: child.id });
  assert.equal(response.status, 409);
  response = await updateFolder(child.id, { parentId: randomUUID() });
  assert.equal(response.status, 404);
  response = await createFolder(name, destination.id);
  assert.equal(response.status, 201);
  const conflictingFolder = await response.json();
  response = await updateFolder(child.id, { parentId: destination.id });
  assert.equal(response.status, 409);
  response = await updateFolder(child.id, { name: 'Renamed' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, 'Renamed');
  response = await updateFolder(child.id, { parentId: destination.id });
  assert.equal(response.status, 200);
  response = await fetch(`${baseUrl}/api/folders/${grandchild.id}`);
  assert.deepEqual((await response.json()).breadcrumbs.map((item) => item.id),
    [destination.id, child.id, grandchild.id]);
  response = await updateFolder(child.id, { parentId: null });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).parentId, null);
  response = await updateFolder(child.id, { parentId: destination.id });
  assert.equal(response.status, 200);

  function fileForm(folderId = grandchild.id, fileName = 'résumé.txt') {
    const form = new FormData();
    form.append('name', fileName);
    form.append('folderId', folderId);
    form.append('file', new Blob(['temporary content'], { type: 'text/plain' }), 'upload');
    return form;
  }
  response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: fileForm() });
  assert.equal(response.status, 201);
  const file = await response.json();
  assert.equal(file.name, 'résumé.txt');
  assert.equal(file.sizeBytes, '17');
  response = await fetch(`${baseUrl}/api/files/${file.id}/download`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'temporary content');
  response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: fileForm() });
  assert.equal(response.status, 409);
  assert.equal(storageObjects.size, 1);

  async function updateFile(fileId, changes) {
    return fetch(`${baseUrl}/api/files/${fileId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }
  const renamedFile = `renamed-${randomUUID()}.txt`;
  response = await updateFile(file.id, { name: renamedFile });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, renamedFile);
  response = await updateFile(file.id, { folderId: null });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).folderId, null);
  response = await fetch(`${baseUrl}/api/files/${file.id}/download`);
  assert.equal(await response.text(), 'temporary content');
  assert.ok(response.headers.get('content-disposition').includes(renamedFile));
  response = await updateFile(file.id, { folderId: randomUUID() });
  assert.equal(response.status, 404);
  response = await updateFile(randomUUID(), { name: 'missing.txt' });
  assert.equal(response.status, 404);
  response = await updateFile(file.id, { folderId: grandchild.id });
  assert.equal(response.status, 200);
  response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: fileForm() });
  assert.equal(response.status, 201);
  const conflictingFile = await response.json();
  response = await updateFile(file.id, { name: 'résumé.txt' });
  assert.equal(response.status, 409);
  response = await updateFile(conflictingFile.id, { name: renamedFile, folderId: null });
  assert.equal(response.status, 200);
  response = await updateFile(file.id, { folderId: null });
  assert.equal(response.status, 409);
  response = await fetch(`${baseUrl}/api/folders/${grandchild.id}`);
  assert.ok((await response.json()).files.some((item) => item.id === file.id));
  assert.equal(storageObjects.size, 2);

  failNextRemoval = true;
  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 502);
  response = await fetch(`${baseUrl}/api/files/${file.id}/download`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'temporary content');
  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.equal(storageObjects.has(file.id), false);
  response = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(response.status, 404);
  response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: fileForm(child.id, 'parent-file.txt') });
  assert.equal(response.status, 201);
  const parentFile = await response.json();
  response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: fileForm(grandchild.id, 'nested-file.txt') });
  assert.equal(response.status, 201);
  const nestedFile = await response.json();
  removalsBeforeFailure = 1;
  response = await fetch(`${baseUrl}/api/folders/${destination.id}`, { method: 'DELETE' });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.message.includes('Some files may already be permanently deleted'), true);
  assert.equal(storageObjects.size, 2);
  assert.equal((await client.query('SELECT id FROM public.files WHERE id = ANY($1::uuid[])',
    [[parentFile.id, nestedFile.id]])).rowCount, 2);
  response = await fetch(`${baseUrl}/api/folders/${destination.id}`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  response = await fetch(`${baseUrl}/api/folders/${grandchild.id}`);
  assert.equal(response.status, 404);
  assert.equal(storageObjects.has(parentFile.id), false);
  assert.equal(storageObjects.has(nestedFile.id), false);
  assert.equal(storageObjects.has(conflictingFile.id), true);
  assert.equal((await client.query('SELECT id FROM public.files WHERE id = ANY($1::uuid[])',
    [[parentFile.id, nestedFile.id]])).rowCount, 0);
  response = await fetch(`${baseUrl}/api/files/${conflictingFile.id}/download`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'temporary content');
  response = await fetch(`${baseUrl}/api/files/${conflictingFile.id}`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.equal(storageObjects.size, 0);

  await client.query('ROLLBACK');
  inTransaction = false;
  const remaining = await client.query(
    'SELECT id FROM public.folders WHERE id = ANY($1::uuid[])',
    [[parent.id, child.id, grandchild.id, destination.id, conflictingFolder.id]],
  );
  assert.equal(remaining.rowCount, 0);
  console.log('Database integration checks passed; test folders rolled back.');
} finally {
  try {
    if (server) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    try {
      if (inTransaction) await client.query('ROLLBACK');
    } finally {
      client.release();
      await pool.end();
    }
  }
}
