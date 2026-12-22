export function getProjectReference(databaseUrl: string, supabaseUrl: string): string {
  let database: URL;
  let storage: URL;
  try {
    database = new URL(databaseUrl);
    storage = new URL(supabaseUrl);
  } catch {
    throw new Error('DATABASE_URL or SUPABASE_URL is invalid.');
  }
  const project = /^([a-z0-9]+)\.supabase\.co$/i.exec(storage.hostname)?.[1];
  if (!project || storage.protocol !== 'https:' ||
      !['postgres:', 'postgresql:'].includes(database.protocol)) {
    throw new Error('Demo reset requires standard hosted Supabase project and database URLs.');
  }
  if (database.search) {
    throw new Error('Demo reset requires DATABASE_URL without query parameters so its target can be verified.');
  }
  let username: string;
  try {
    username = decodeURIComponent(database.username);
  } catch {
    throw new Error('DATABASE_URL contains an invalid username.');
  }
  const direct = database.hostname === `db.${project}.supabase.co`;
  const pooler = database.hostname.endsWith('.pooler.supabase.com') && username.endsWith(`.${project}`);
  if (!direct && !pooler) {
    throw new Error('DATABASE_URL and SUPABASE_URL must identify the same standard Supabase project.');
  }
  return project;
}
