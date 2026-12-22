import { readFileSync } from 'node:fs';
import pg from 'pg';

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Add it to the project .env file.');
  }

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }

  if (['sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some((key) => databaseUrl.searchParams.has(key))) {
    throw new Error('Remove SSL parameters from DATABASE_URL; TLS verification is configured by the application.');
  }

  const caPath = process.env.DATABASE_CA_CERT_PATH;
  let ca: string | undefined;
  if (caPath) {
    try {
      ca = readFileSync(caPath, 'utf8');
    } catch {
      throw new Error('Unable to read the certificate at DATABASE_CA_CERT_PATH.');
    }
  }

  return new pg.Pool({
    connectionString,
    ssl: ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
  });
}
