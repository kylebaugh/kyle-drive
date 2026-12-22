import { createPool } from '../db.ts';
import { createRootFolders } from '../folders.ts';

const pool = createPool();
try {
  const created = await createRootFolders(pool, ['Coding', 'D&D', 'Dogs', 'Home', 'Music', 'Pictures', 'Theatre']);
  console.log(`Created ${created.length} default root folder(s); existing names were left unchanged.`);
} finally {
  await pool.end();
}
