import { createClient } from '@supabase/supabase-js';
import { MAX_FILE_SIZE } from '../files.ts';
import { STORAGE_BUCKET } from '../storage.ts';

async function setup(): Promise<boolean> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    console.error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env first.');
    return false;
  }

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const existing = await client.storage.getBucket(STORAGE_BUCKET);
  if (existing.error) {
    const notFound = existing.error.status === 404 || existing.error.statusCode === '404' ||
      ('code' in existing.error && existing.error.code === 'NoSuchBucket');
    if (!notFound) {
      console.error(`Unable to inspect the bucket (HTTP ${existing.error.status ?? 'unknown'}).`);
      return false;
    }

    const created = await client.storage.createBucket(STORAGE_BUCKET, {
      public: false,
      fileSizeLimit: MAX_FILE_SIZE,
    });
    if (created.error) {
      console.error(`Unable to create the bucket (HTTP ${created.error.status ?? 'unknown'}).`);
      return false;
    }
    console.log('Created the storage bucket.');
  }

  const verified = existing.data ? existing : await client.storage.getBucket(STORAGE_BUCKET);
  if (verified.error || !verified.data) {
    console.error('Unable to verify the bucket settings.');
    return false;
  }
  if (verified.data.public || verified.data.file_size_limit !== MAX_FILE_SIZE ||
      (verified.data.allowed_mime_types && verified.data.allowed_mime_types.length > 0)) {
    console.error('The bucket does not match the required private 5 MiB configuration. No existing settings were changed.');
    return false;
  }
  console.log('Verified the bucket is private with a 5 MiB limit.');
  return true;
}

if (!await setup()) process.exitCode = 1;
