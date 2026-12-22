import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { createClient } from '@supabase/supabase-js';
import { createPool } from '../db.ts';
import { createFileRepository, createFileService } from '../files.ts';
import { createFolderStore } from '../folders.ts';
import { createFileStorage, STORAGE_BUCKET } from '../storage.ts';
import { clearDemoRecords, resetDemo } from './demo-data.ts';
import { getProjectReference } from './reset-target.ts';

async function main(): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error('Demo reset requires an interactive terminal for confirmation.');
  }
  const databaseUrl = process.env.DATABASE_URL;
  const supabaseUrl = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!databaseUrl || !supabaseUrl || !secretKey) {
    throw new Error('DATABASE_URL, SUPABASE_URL, and SUPABASE_SECRET_KEY must be configured.');
  }
  const project = getProjectReference(databaseUrl, supabaseUrl);
  console.log(`This permanently deletes all files in the ${STORAGE_BUCKET} bucket and all rows in public.files and public.folders on project ${project}.`);
  console.log('Stop the application and any other writers before continuing.');
  const prompt = createInterface({ input: stdin, output: stdout });
  let answer: string;
  try {
    answer = await prompt.question(`Type RESET ${project} to continue: `);
  } finally {
    prompt.close();
  }
  if (answer !== `RESET ${project}`) {
    console.log('Reset cancelled. No data was changed.');
    return;
  }

  const pool = createPool();
  try {
    await pool.query('SELECT 1 FROM public.folders LIMIT 0');
    await pool.query('SELECT 1 FROM public.files LIMIT 0');
    const supabase = createClient(supabaseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const storage = createFileStorage();
    await resetDemo(
      async () => {
        console.log('Emptying the Storage bucket...');
        const { error } = await supabase.storage.emptyBucket(STORAGE_BUCKET);
        if (error) throw new Error(`Storage bucket could not be emptied (HTTP ${error.status ?? 'unknown'}).`);
      },
      async () => {
        console.log('Removing file and folder records...');
        await clearDemoRecords(pool);
      },
      createFolderStore(pool, storage),
      createFileService(createFileRepository(pool), storage),
      (name) => console.log(`Restored ${name}.`),
    );
    console.log('Demo reset complete.');
  } catch (error: unknown) {
    console.error('Demo reset did not complete. Storage and database changes cannot be rolled back together; the demo may be incomplete. Stop other writers and rerun the reset.');
    throw error;
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : 'Demo reset failed.');
  process.exitCode = 1;
}
