import { readFileSync } from 'node:fs';
import pg from 'pg';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error('DATABASE_URL is not set. Add it to the project .env file.');
  process.exit(1);
}

let databaseUrl: URL;
try {
  databaseUrl = new URL(connectionString);
} catch {
  console.error('DATABASE_URL is not a valid URL.');
  process.exit(1);
}

if (['sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some((key) => databaseUrl.searchParams.has(key))) {
  console.error('Remove SSL parameters from DATABASE_URL; TLS verification is configured by the application.');
  process.exit(1);
}

const caPath = process.env.DATABASE_CA_CERT_PATH;
let ca: string | undefined;
if (caPath) {
  try {
    ca = readFileSync(caPath, 'utf8');
  } catch {
    console.error('Unable to read the certificate at DATABASE_CA_CERT_PATH.');
    process.exit(1);
  }
}

const pool = new pg.Pool({
  connectionString,
  ssl: ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: true },
  connectionTimeoutMillis: 10000,
});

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
