import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../src/app.ts';
import { FolderOperationError } from '../src/folders.ts';

const id = 'a56e098a-8209-4012-a98b-e51be98b1810';
const defaults = {
  getRootContents: async () => ({ folders: [], files: [] }),
  getFolderContents: async () => null,
  createFolder: async (name, parentId) => ({ id, name, parentId }),
  updateFolder: async (folderId, changes) => ({ id: folderId, ...changes }),
  deleteFolder: async () => true,
};

async function withServer(overrides, run) {
  const server = createApp({ ...defaults, ...overrides }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('root endpoint returns immediate contents', async () => {
  const contents = {
    folders: [{ id: 'folder-id', parentId: null, name: 'Documents' }],
    files: [{ id: 'file-id', folderId: null, name: 'notes.txt', sizeBytes: '9007199254740993' }],
  };
  await withServer({ getRootContents: async () => contents }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/folders/root`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), contents);
  });
});

test('root endpoint returns a safe error when loading fails', async () => {
  await withServer({ getRootContents: async () => { throw new Error('sensitive database detail'); } }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/folders/root`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: { message: 'Unable to load folder contents.' } });
  });
});

test('nested folder endpoint validates IDs and returns breadcrumbs or 404', async () => {
    const contents = {
      folder: { id, name: 'Work' },
      breadcrumbs: [{ id, name: 'Work' }],
      folders: [],
      files: [],
    };
    await withServer({ getFolderContents: async (folderId) => folderId === id ? contents : null }, async (baseUrl) => {
      let response = await fetch(`${baseUrl}/api/folders/${id}`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), contents);
      response = await fetch(`${baseUrl}/api/folders/invalid`);
      assert.equal(response.status, 400);
      response = await fetch(`${baseUrl}/api/folders/12debb24-6420-45b4-b78f-94d391a71c40`);
      assert.equal(response.status, 404);
    });
  });

test('folder creation trims the name and preserves root or nested parent', async () => {
    await withServer({}, async (baseUrl) => {
      for (const parentId of [null, id]) {
        const response = await fetch(`${baseUrl}/api/folders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '  Documents  ', parentId }),
        });
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), { id, name: 'Documents', parentId });
      }
      const unicodeName = '🙂'.repeat(255);
      const response = await fetch(`${baseUrl}/api/folders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: unicodeName, parentId: null }),
      });
      assert.equal(response.status, 201);
    });
  });

test('folder creation rejects invalid names and destinations', async () => {
    await withServer({}, async (baseUrl) => {
      for (const body of [
        { name: '  ', parentId: null },
        { name: 'a'.repeat(256), parentId: null },
        { name: '🙂'.repeat(256), parentId: null },
        { name: 'bad\u0000name', parentId: null },
        { name: 'Valid', parentId: 'not-a-uuid' },
        { name: 'Valid' },
      ]) {
        const response = await fetch(`${baseUrl}/api/folders`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal(response.status, 400);
      }
    });
  });

test('folder creation maps name conflicts and missing parents to useful errors', async () => {
    for (const [code, constraint, status] of [
      ['23505', 'folders_unique_sibling_name', 409],
      ['23503', 'folders_parent_id_fkey', 404],
    ]) {
      const error = Object.assign(new Error('database details'), { code, constraint });
      await withServer({ createFolder: async () => { throw error; } }, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/folders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Documents', parentId: null }),
        });
        assert.equal(response.status, status);
        const body = await response.json();
        assert.ok(body.error.message);
        assert.doesNotMatch(body.error.message, /database details/);
      });
    }
});

test('folder updates distinguish an omitted parent from an explicit root move', async () => {
        const calls = [];
        await withServer({
          updateFolder: async (folderId, changes) => {
            calls.push({ folderId, changes });
            return { id: folderId, name: changes.name ?? 'Existing', parentId: changes.parentId };
          },
        }, async (baseUrl) => {
          for (const body of [{ name: '  Renamed  ' }, { parentId: null }]) {
            const response = await fetch(`${baseUrl}/api/folders/${id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            assert.equal(response.status, 200);
          }
          assert.deepEqual(calls, [
            { folderId: id, changes: { name: 'Renamed' } },
            { folderId: id, changes: { parentId: null } },
          ]);
          for (const body of [{}, { name: ' ' }, { parentId: 'invalid' }, { unexpected: true }]) {
            const response = await fetch(`${baseUrl}/api/folders/${id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            assert.equal(response.status, 400);
          }
        });
});

test('folder updates report missing folders, conflicts, and invalid moves', async () => {
        const cases = [
          { store: async () => null, status: 404 },
          { store: async () => { throw new FolderOperationError('Invalid move.', 409); }, status: 409 },
          { store: async () => { throw Object.assign(new Error('database details'), { code: '23505', constraint: 'folders_unique_sibling_name' }); }, status: 409 },
        ];
        for (const item of cases) {
          await withServer({ updateFolder: item.store }, async (baseUrl) => {
            const response = await fetch(`${baseUrl}/api/folders/${id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null }),
            });
            assert.equal(response.status, item.status);
          });
        }
});

test('folder deletion handles success, missing folders, and protected files', async () => {
        const cases = [
          { store: async () => true, status: 200 },
          { store: async () => false, status: 404 },
          { store: async () => { throw Object.assign(new Error('database details'), { code: '23503', constraint: 'files_folder_id_fkey' }); }, status: 409 },
        ];
        for (const item of cases) {
          await withServer({ deleteFolder: item.store }, async (baseUrl) => {
            const response = await fetch(`${baseUrl}/api/folders/${id}`, { method: 'DELETE' });
            assert.equal(response.status, item.status);
          });
        }
});
