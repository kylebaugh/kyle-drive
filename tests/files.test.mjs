import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../src/app.ts';
import { createFileRepository, createFileService, FileOperationError, MAX_FILE_SIZE } from '../src/files.ts';
import { StorageConfigurationError } from '../src/storage.ts';

const id = 'a56e098a-8209-4012-a98b-e51be98b1810';
const folders = {};

async function withServer(files, run) {
  const server = createApp(folders, files).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function form(size, name = 'résumé.txt', folderId = '') {
  const body = new FormData();
  body.append('name', name);
  body.append('folderId', folderId);
  body.append('file', new Blob([new Uint8Array(size)], { type: 'text/plain' }), 'upload');
  return body;
}

test('upload accepts the exact size limit and preserves the Unicode filename', async () => {
  let received;
  await withServer({
    upload: async (file) => { received = file; return { id, name: file.name }; },
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form(MAX_FILE_SIZE) });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).name, 'résumé.txt');
    assert.equal(received.data.length, MAX_FILE_SIZE);
    assert.equal(received.folderId, null);
    assert.equal(received.mimeType, 'text/plain');
  });
});

test('upload rejects oversized and invalid files without calling storage', async () => {
  let calls = 0;
  await withServer({ upload: async () => { calls++; } }, async (baseUrl) => {
    let response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form(MAX_FILE_SIZE + 1) });
    assert.equal(response.status, 413);
    response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form(1, '../bad.txt') });
    assert.equal(response.status, 400);
    response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form(1, 'ok.txt', 'invalid') });
    assert.equal(response.status, 400);
    response = await fetch(`${baseUrl}/api/files`, {
      method: 'POST', headers: { Origin: 'https://example.com' }, body: form(1),
    });
    assert.equal(response.status, 403);
    assert.equal(calls, 0);
  });
});

test('Vite proxy preserves the browser origin for uploads', async () => {
  const require = createRequire(new URL('../client/package.json', import.meta.url));
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
  await withServer({ upload: async (file) => ({ id, name: file.name }) }, async (apiUrl) => {
    const previousTarget = process.env.API_PROXY_TARGET;
    process.env.API_PROXY_TARGET = apiUrl;
    let vite;
    try {
      vite = await createServer({
        configFile: fileURLToPath(new URL('../client/vite.config.ts', import.meta.url)),
        root: fileURLToPath(new URL('../client/', import.meta.url)),
        envFile: false,
        logLevel: 'silent',
        server: { host: '127.0.0.1', port: 0 },
      });
    } finally {
      if (previousTarget === undefined) delete process.env.API_PROXY_TARGET;
      else process.env.API_PROXY_TARGET = previousTarget;
    }
    try {
      await vite.listen();
      const baseUrl = `http://127.0.0.1:${vite.httpServer.address().port}`;
      const response = await fetch(`${baseUrl}/api/files`, {
        method: 'POST', headers: { Origin: baseUrl }, body: form(1),
      });
      assert.equal(response.status, 201);
    } finally {
      await vite.close();
    }
  });
});

test('download uses attachment headers and returns the original bytes', async () => {
  await withServer({
    download: async (fileId) => fileId === id ? { name: 'résumé.txt', data: Buffer.from('hello') } : null,
  }, async (baseUrl) => {
    let response = await fetch(`${baseUrl}/api/files/${id}/download`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /^attachment;/);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), 'hello');
    response = await fetch(`${baseUrl}/api/files/12debb24-6420-45b4-b78f-94d391a71c40/download`);
    assert.equal(response.status, 404);
  });
});

test('file updates validate names and distinguish omitted destinations from root', async () => {
  const calls = [];
  await withServer({
    update: async (fileId, changes) => {
      calls.push({ fileId, changes });
      return { id: fileId, ...changes };
    },
  }, async (baseUrl) => {
    for (const body of [{ name: '  renamed.txt  ' }, { folderId: null }, { folderId: id }]) {
      const response = await fetch(`${baseUrl}/api/files/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
    }
    assert.deepEqual(calls, [
      { fileId: id, changes: { name: 'renamed.txt' } },
      { fileId: id, changes: { folderId: null } },
      { fileId: id, changes: { folderId: id } },
    ]);
    for (const body of [{}, { name: ' ' }, { name: '../bad.txt' }, { name: 'a'.repeat(256) },
      { name: 'bad\u0001.txt' }, { folderId: 'invalid' }, { unexpected: true }]) {
      const response = await fetch(`${baseUrl}/api/files/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
    const response = await fetch(`${baseUrl}/api/files/invalid`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ok.txt' }),
    });
    assert.equal(response.status, 400);
    assert.equal(calls.length, 3);
  });
});

test('file updates report missing files, destination conflicts, and missing folders', async () => {
  const cases = [
    { update: async () => null, status: 404, message: 'File not found.' },
    { update: async () => { throw Object.assign(new Error('database details'), { code: '23505', constraint: 'files_unique_sibling_name' }); }, status: 409, message: 'A file with that name already exists in the destination. Choose a different name.' },
    { update: async () => { throw Object.assign(new Error('database details'), { code: '23503', constraint: 'files_folder_id_fkey' }); }, status: 404, message: 'Destination folder not found.' },
  ];
  for (const item of cases) {
    await withServer({ update: item.update }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/files/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderId: null }),
      });
      assert.equal(response.status, item.status);
      assert.equal((await response.json()).error.message, item.message);
    });
  }
});

test('file deletion validates IDs and reports success, missing files, and failures', async () => {
  const cases = [
    { remove: async () => true, status: 200, body: { deleted: true } },
    { remove: async () => false, status: 404, body: { error: { message: 'File not found.' } } },
    { remove: async () => { throw new FileOperationError('Storage unavailable.', 502); }, status: 502, body: { error: { message: 'Storage unavailable.' } } },
  ];
  for (const item of cases) {
    await withServer({ delete: item.remove }, async (baseUrl) => {
      let response = await fetch(`${baseUrl}/api/files/invalid`, { method: 'DELETE' });
      assert.equal(response.status, 400);
      response = await fetch(`${baseUrl}/api/files/${id}`, { method: 'DELETE' });
      assert.equal(response.status, item.status);
      assert.deepEqual(await response.json(), item.body);
    });
  }
});

function deletionFixture({ failCommit = false } = {}) {
  const storageKey = 'c630dddb-22ca-4c72-91d2-0832eba046b3';
  let metadataExists = true;
  let objectExists = true;
  let failStorage = false;
  let metadataAtBegin = false;
  const client = {
    async query(sql) {
      if (sql === 'BEGIN') metadataAtBegin = metadataExists;
      else if (sql.startsWith('SELECT storage_key')) {
        return { rows: metadataExists ? [{ storageKey }] : [] };
      } else if (sql.startsWith('DELETE FROM public.files')) {
        metadataExists = false;
        return { rowCount: 1 };
      } else if (sql === 'COMMIT' && failCommit) {
        failCommit = false;
        throw new Error('connection lost');
      } else if (sql === 'ROLLBACK') metadataExists = metadataAtBegin;
      return { rows: [] };
    },
    release() {},
  };
  const service = createFileService(createFileRepository({ connect: async () => client }), {
    remove: async (key) => {
      assert.equal(key, storageKey);
      objectExists = false;
      if (failStorage) {
        failStorage = false;
        throw new Error('response lost');
      }
    },
  });
  return {
    service,
    failNextStorage: () => { failStorage = true; },
    state: () => ({ metadataExists, objectExists }),
  };
}

test('uncertain storage deletion retains metadata and can be retried', async () => {
  const fixture = deletionFixture();
  fixture.failNextStorage();
  await assert.rejects(() => fixture.service.delete(id),
    (error) => error instanceof FileOperationError && error.status === 502);
  assert.deepEqual(fixture.state(), { metadataExists: true, objectExists: false });
  assert.equal(await fixture.service.delete(id), true);
  assert.deepEqual(fixture.state(), { metadataExists: false, objectExists: false });
  assert.equal(await fixture.service.delete(id), false);
});

test('uncertain database commit is reported and deletion can be retried', async () => {
  const fixture = deletionFixture({ failCommit: true });
  await assert.rejects(() => fixture.service.delete(id),
    (error) => error instanceof FileOperationError && error.status === 500);
  assert.deepEqual(fixture.state(), { metadataExists: true, objectExists: false });
  assert.equal(await fixture.service.delete(id), true);
  assert.deepEqual(fixture.state(), { metadataExists: false, objectExists: false });
});

test('known metadata conflicts remove the uploaded object', async () => {
  const calls = [];
  const service = createFileService({
    folderExists: async () => true,
    create: async () => { throw Object.assign(new Error(), { code: '23505', constraint: 'files_unique_sibling_name' }); },
  }, {
    upload: async (key) => calls.push(['upload', key]),
    remove: async (key) => calls.push(['remove', key]),
  });
  await assert.rejects(
    () => service.upload({ name: 'same.txt', folderId: null, mimeType: 'text/plain', data: Buffer.from('x') }),
    (error) => error instanceof FileOperationError && error.status === 409,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1], calls[1][1]);
});

test('unknown metadata outcomes preserve the object for reconciliation', async () => {
  let removed = false;
  const service = createFileService({
    folderExists: async () => true,
    create: async () => { throw new Error('connection lost'); },
  }, {
    upload: async () => {},
    remove: async () => { removed = true; },
  });
  await assert.rejects(
    () => service.upload({ name: 'file.txt', folderId: null, mimeType: 'text/plain', data: Buffer.from('x') }),
    (error) => error instanceof FileOperationError && error.status === 500,
  );
  assert.equal(removed, false);
});

test('missing configuration and cleanup failure are reported explicitly', async () => {
  const file = { name: 'file.txt', folderId: null, mimeType: 'text/plain', data: Buffer.from('x') };
  const missing = createFileService({}, {
    upload: async () => { throw new StorageConfigurationError(); },
  });
  await assert.rejects(() => missing.upload(file), (error) => error instanceof FileOperationError && error.status === 503);

  const cleanup = createFileService({
    create: async () => { throw Object.assign(new Error(), { code: '23505', constraint: 'files_unique_sibling_name' }); },
  }, {
    upload: async () => {},
    remove: async () => { throw new Error('storage unavailable'); },
  });
  await assert.rejects(() => cleanup.upload(file), (error) => error instanceof FileOperationError && error.status === 502);
});
