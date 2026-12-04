import postgres from 'postgres';
import { runMigrations } from '../src/db/migrations.js';
import { TEST_DATABASE_URL } from './env.js';

/** Create the test database if it's missing, then migrate it. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  url.pathname = '/postgres';
  const admin = postgres(url.href, { max: 1, onnotice: () => {} });
  try {
    const rows = await admin`select 1 from pg_database where datname = ${dbName}`;
    if (rows.length === 0) await admin.unsafe(`create database "${dbName.replace(/"/g, '""')}"`);
  } catch (err) {
    throw new Error(
      `Could not reach Postgres at ${url.host}. Is docker compose up? (${String(err)})`,
      { cause: err },
    );
  } finally {
    await admin.end({ timeout: 5 });
  }
  await runMigrations(TEST_DATABASE_URL);
}
