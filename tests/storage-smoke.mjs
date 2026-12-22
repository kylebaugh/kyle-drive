import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { createPool } from '../src/db.ts';
import { createFileService, MAX_FILE_SIZE } from '../src/files.ts';
import { createFileStorage, STORAGE_BUCKET } from '../src/storage.ts';

const storage = createFileStorage();
const uploaded = new Set();
const metadata = new Map();
const trackedStorage = {
  upload: async (key, data, mimeType) => {
    await storage.upload(key, data, mimeType);
    uploaded.add(key);
  },
  download: (key) => storage.download(key),
  remove: async (key) => {
    await storage.remove(key);
    uploaded.delete(key);
  },
};
const repository = {
  folderExists: async () => true,
  create: async (id, file) => {
    const record = {
      id, name: file.name, folderId: file.folderId, storageKey: id,
      sizeBytes: String(file.data.length), mimeType: file.mimeType,
    };
    metadata.set(id, record);
    return record;
  },
  find: async (id) => metadata.get(id) ?? null,
};
const server = createApp({}, createFileService(repository, trackedStorage)).listen(0, '127.0.0.1');
const pool = createPool();
try {
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const bytes = Buffer.alloc(MAX_FILE_SIZE, 42);
  const form = new FormData();
  form.append('name', 'storage-smoke.bin');
  form.append('folderId', '');
  form.append('file', new Blob([bytes], { type: 'application/octet-stream' }), 'upload');
  let response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form });
  assert.equal(response.status, 201);
  const file = await response.json();
  assert.equal(file.sizeBytes, String(MAX_FILE_SIZE));
  response = await fetch(`${baseUrl}/api/files/${file.id}/download`);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  console.log('Uploaded and downloaded a 5 MiB test object.');
} finally {
  try {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } finally {
    try {
      const keys = [...uploaded];
      for (const key of keys) {
        try {
          await trackedStorage.remove(key);
        } catch {
          throw new Error(`Could not remove temporary storage object ${key}; manual cleanup is required.`);
        }
      }
      if (keys.length > 0) {
        const remaining = await pool.query(
          'SELECT name FROM storage.objects WHERE bucket_id = $1 AND name = ANY($2::text[])',
          [STORAGE_BUCKET, keys],
        );
        assert.equal(remaining.rowCount, 0, 'Temporary storage objects still exist.');
        console.log('Temporary storage object removed and verified.');
      }
    } finally {
      await pool.end();
    }
  }
}
