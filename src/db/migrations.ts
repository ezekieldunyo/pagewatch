import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/** Apply all pending migrations in ./drizzle to the given database. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: 'drizzle' });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * Create the database named in `databaseUrl` if it doesn't exist yet
 * (connecting to the server's `postgres` database to do so).
 * Returns true if it was created.
 */
export async function ensureDatabase(databaseUrl: string): Promise<boolean> {
  const url = new URL(databaseUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1));
  if (!dbName) throw new Error('The database URL has no database name');
  url.pathname = '/postgres';
  const admin = postgres(url.href, { max: 1, onnotice: () => {} });
  try {
    const rows = await admin`select 1 from pg_database where datname = ${dbName}`;
    if (rows.length > 0) return false;
    await admin.unsafe(`create database "${dbName.replace(/"/g, '""')}"`);
    return true;
  } catch (err) {
    throw new Error(
      `Could not reach Postgres at ${url.host}. Is docker compose up? (${String(err)})`,
      { cause: err },
    );
  } finally {
    await admin.end({ timeout: 5 });
  }
}
