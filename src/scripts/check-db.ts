import { createPool } from '../db.ts';

const pool = createPool();

try {
  await pool.query('SELECT 1');
  console.log('Database connection successful.');
} catch (error: unknown) {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    && /^[A-Z0-9_]{1,30}$/.test(error.code) ? ` (${error.code})` : '';
  console.error(`Database connection failed${code}. Check the connection settings and network access.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
