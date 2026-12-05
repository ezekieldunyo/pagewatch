import { ensureDatabase, runMigrations } from '../src/db/migrations.js';
import { TEST_DATABASE_URL } from './env.js';

/** Create the test database if it's missing, then migrate it. */
export default async function setup(): Promise<void> {
  await ensureDatabase(TEST_DATABASE_URL);
  await runMigrations(TEST_DATABASE_URL);
}
