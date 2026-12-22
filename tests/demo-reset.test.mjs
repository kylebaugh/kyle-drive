import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { clearDemoRecords, DEFAULT_ROOT_FOLDERS, resetDemo } from '../src/scripts/demo-data.ts';
import { getProjectReference } from '../src/scripts/reset-target.ts';

function fakeDemo() {
  const folders = [];
  const files = [];
  const objects = new Map([['orphan', Buffer.from('old')]]);
  const events = [];
  let nextId = 0;
  return {
    folders,
    files,
    objects,
    events,
    async emptyBucket() { events.push('bucket'); objects.clear(); },
    async clearRecords() { events.push('database'); folders.length = 0; files.length = 0; },
    folderStore: {
      async createFolder(name, parentId) {
        const folder = { id: String(++nextId), name, parentId };
        folders.push(folder);
        return folder;
      },
    },
    fileService: {
      async upload(file) {
        files.push(file);
        objects.set(String(++nextId), file.data);
      },
    },
    onRootComplete(name) { events.push(name); },
  };
}

async function run(demo) {
  await resetDemo(demo.emptyBucket, demo.clearRecords, demo.folderStore, demo.fileService, demo.onRootComplete);
}

test('reset removes old demo data and restores nested folders and real sample files', async () => {
  const demo = fakeDemo();
  demo.folders.push({ id: 'old', name: 'Old', parentId: null });
  demo.files.push({ name: 'old.txt' });
  await run(demo);

  assert.deepEqual(demo.events.slice(0, 2), ['bucket', 'database']);
  assert.deepEqual(demo.folders.filter((folder) => folder.parentId === null).map((folder) => folder.name), DEFAULT_ROOT_FOLDERS);
  assert.equal(demo.folders.length, 28);
  assert.equal(demo.files.length, 28);
  assert.equal(demo.objects.size, 28);
  assert.equal(demo.objects.has('orphan'), false);
  for (const root of demo.folders.filter((folder) => folder.parentId === null)) {
    const sample = demo.folders.find((folder) => folder.parentId === root.id && folder.name === 'Sample Data');
    const topic = demo.folders.find((folder) => folder.parentId === sample.id);
    const nested = demo.folders.find((folder) => folder.parentId === topic.id);
    assert.ok(nested);
    assert.deepEqual(demo.files.filter((file) => file.folderId === sample.id).map((file) => file.name), ['Read me.txt']);
    assert.deepEqual(demo.files.filter((file) => file.folderId === topic.id).map((file) => file.name), ['Sample list.csv', 'Sample overview.pdf']);
    assert.deepEqual(demo.files.filter((file) => file.folderId === nested.id).map((file) => file.name), ['Sample image.svg']);
    const pdf = demo.files.find((file) => file.folderId === topic.id && file.mimeType === 'application/pdf').data.toString();
    assert.match(pdf, /^%PDF-1\.4\n/);
    assert.match(pdf, /%%EOF\n$/);
    const xref = Number(/startxref\n(\d+)\n/.exec(pdf)[1]);
    assert.equal(pdf.slice(xref, xref + 4), 'xref');
  }
  await run(demo);
  assert.equal(demo.folders.length, 28);
  assert.equal(demo.files.length, 28);
  assert.equal(demo.objects.size, 28);
});

test('reset stops after bucket or database failures without starting the next step', async () => {
  const bucketFailure = fakeDemo();
  bucketFailure.emptyBucket = async () => { throw new Error('bucket unavailable'); };
  await assert.rejects(run(bucketFailure), /bucket unavailable/);
  assert.deepEqual(bucketFailure.events, []);
  assert.equal(bucketFailure.objects.has('orphan'), true);

  const databaseFailure = fakeDemo();
  databaseFailure.clearRecords = async () => { throw new Error('database unavailable'); };
  await assert.rejects(run(databaseFailure), /database unavailable/);
  assert.deepEqual(databaseFailure.events, ['bucket']);
  assert.equal(databaseFailure.folders.length, 0);
  assert.equal(databaseFailure.files.length, 0);
});

test('a failed seed stops and a later reset can start again', async () => {
  const demo = fakeDemo();
  const originalUpload = demo.fileService.upload;
  demo.fileService.upload = async () => { throw new Error('upload failed'); };
  await assert.rejects(run(demo), /upload failed/);
  assert.equal(demo.folders.length, 4);
  assert.equal(demo.events.includes('Coding'), false);
  demo.fileService.upload = originalUpload;
  await run(demo);
  assert.equal(demo.folders.length, 28);
  assert.equal(demo.files.length, 28);
  assert.equal(demo.objects.size, 28);
});

test('database cleanup rolls back if deletion fails', async () => {
  const queries = [];
  let released;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          queries.push(sql);
          if (sql === 'DELETE FROM public.folders') throw new Error('delete failed');
        },
        release(discard) { released = discard; },
      };
    },
  };
  await assert.rejects(clearDemoRecords(pool), /delete failed/);
  assert.deepEqual(queries, ['BEGIN', 'DELETE FROM public.files', 'DELETE FROM public.folders', 'ROLLBACK']);
  assert.equal(released, false);
});

test('reset accepts only matching standard Supabase project endpoints', () => {
  const url = 'https://project123.supabase.co';
  assert.equal(getProjectReference('postgresql://postgres:password@db.project123.supabase.co:5432/postgres', url), 'project123');
  assert.equal(getProjectReference('postgresql://postgres.project123:password@aws-0-region.pooler.supabase.com:5432/postgres', url), 'project123');
  assert.throws(() => getProjectReference('postgresql://postgres.other:password@aws-0-region.pooler.supabase.com:5432/postgres', url), /same standard Supabase project/);
  assert.throws(() => getProjectReference('postgresql://postgres:password@db.other.supabase.co:5432/postgres', url), /same standard Supabase project/);
  assert.throws(() => getProjectReference('postgresql://postgres:password@localhost/postgres', url), /same standard Supabase project/);
  assert.throws(() => getProjectReference('postgresql://postgres:password@db.project123.supabase.co/postgres?host=db.other.supabase.co', url), /without query parameters/);
  assert.throws(() => getProjectReference('invalid', url), /invalid/);
});

test('reset refuses non-interactive execution before accessing configuration', () => {
  const result = spawnSync(process.execPath, ['src/scripts/reset-demo.ts'], {
    cwd: new URL('..', import.meta.url),
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interactive terminal/);
});
