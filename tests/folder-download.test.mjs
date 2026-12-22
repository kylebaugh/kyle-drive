import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { createApp } from '../src/app.ts';
import { createFolderDownload } from '../src/folder-archive.ts';

const rootId = 'a56e098a-8209-4012-a98b-e51be98b1810';
const childId = '12debb24-6420-45b4-b78f-94d391a71c40';
const emptyId = 'c630dddb-22ca-4c72-91d2-0832eba046b3';
const fileId = '3abff3ed-850d-4c41-8ce9-9f2da7f4455a';
const nestedId = 'bcd64d94-a9d5-49c7-8bbc-ce0c482d9864';
const rows = [
  { type: 'folder', id: rootId, parentId: null, name: 'Source', storageKey: null },
  { type: 'folder', id: childId, parentId: rootId, name: 'Child', storageKey: null },
  { type: 'folder', id: emptyId, parentId: childId, name: 'Empty', storageKey: null },
  { type: 'file', id: fileId, parentId: rootId, name: 'notes.txt', storageKey: 'one' },
  { type: 'file', id: nestedId, parentId: childId, name: 'table.csv', storageKey: 'two' },
];

async function withServer(store, run) {
  const server = createApp(store, {}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('folder download preserves nested files and empty folders in a ZIP', async () => {
  const reads = [];
  const download = createFolderDownload(rows, rootId, {
    download: async (key) => { reads.push(key); return Buffer.from(key === 'one' ? 'hello' : 'a,b\n1,2'); },
  });
  assert.equal(reads.length, 0);
  await withServer({ getFolderDownload: async () => download }, async (base) => {
    const response = await fetch(`${base}/api/folders/${rootId}/download`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /attachment;.*Source\.zip/);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
    assert.ok('Source/' in entries);
    assert.ok('Source/Child/' in entries);
    assert.ok('Source/Child/Empty/' in entries);
    assert.equal(strFromU8(entries['Source/notes.txt']), 'hello');
    assert.equal(strFromU8(entries['Source/Child/table.csv']), 'a,b\n1,2');
    assert.deepEqual(reads.sort(), ['one', 'two']);
  });
});

test('folder download rejects invalid or missing folders and handles an empty folder', async () => {
  const empty = createFolderDownload([rows[0]], rootId, { download: async () => { throw new Error('Unexpected read'); } });
  await withServer({ getFolderDownload: async (id) => id === rootId ? empty : null }, async (base) => {
    assert.equal((await fetch(`${base}/api/folders/invalid/download`)).status, 400);
    assert.equal((await fetch(`${base}/api/folders/${childId}/download`)).status, 404);
    const response = await fetch(`${base}/api/folders/${rootId}/download`);
    const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
    assert.deepEqual(Object.keys(entries), ['Source/']);
  });
});

test('archive paths remain safe and distinct for Windows extraction', async () => {
  const tricky = [
    rows[0],
    { type: 'folder', id: childId, parentId: rootId, name: '..', storageKey: null },
    { type: 'file', id: fileId, parentId: rootId, name: 'a/b.txt', storageKey: 'one' },
    { type: 'file', id: nestedId, parentId: rootId, name: 'A%2Fb.txt', storageKey: 'two' },
    { type: 'file', id: emptyId, parentId: rootId, name: 'CON.txt', storageKey: 'three' },
    { type: 'file', id: 'one-more', parentId: rootId, name: 'a/B.txt', storageKey: 'four' },
  ];
  const download = createFolderDownload(tricky, rootId, { download: async (key) => Buffer.from(key) });
  const paths = download.entries.map((entry) => entry.path);
  assert.equal(new Set(paths.map((path) => path.toLowerCase())).size, paths.length);
  assert.ok(paths.includes('Source/%2E%2E/'));
  assert.ok(paths.includes('Source/%43ON.txt'));
  assert.ok(paths.some((path) => path.includes('%2F')));
  assert.ok(paths.some((path) => path.includes('%25')));
  for (const path of paths) {
    assert.ok(!path.startsWith('/') && !path.includes('\\'));
    assert.ok(!path.split('/').some((part) => part === '..' || part === '.'));
  }
  const contents = await Promise.all(download.entries.filter((entry) => entry.type === 'file').map((entry) => entry.read()));
  assert.deepEqual(contents.map(String).sort(), ['four', 'one', 'three', 'two']);
});

test('a storage failure interrupts the ZIP instead of returning a partial success', async () => {
  for (const failAt of [1, 2]) {
    let reads = 0;
    const download = createFolderDownload(rows, rootId, { download: async () => {
      if (++reads === failAt) throw new Error('offline');
      return Buffer.from('ok');
    } });
    await withServer({ getFolderDownload: async () => download }, async (base) => {
      try {
        const response = await fetch(`${base}/api/folders/${rootId}/download`);
        if (!response.ok) {
          assert.equal(response.status, 502);
        } else {
          await assert.rejects(response.arrayBuffer());
        }
      } catch (error) {
        assert.ok(error instanceof TypeError);
      }
      assert.equal(reads, failAt);
    });
  }
});
