import { createPool } from '../db.ts';
import { createRootFolders } from '../folders.ts';
import { DEFAULT_ROOT_FOLDERS } from './demo-data.ts';

const pool = createPool();
try {
  const created = await createRootFolders(pool, DEFAULT_ROOT_FOLDERS);
  console.log(`Created ${created.length} default root folder(s); existing names were left unchanged.`);
} finally {
  await pool.end();
}
