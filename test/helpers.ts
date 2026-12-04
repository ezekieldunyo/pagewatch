import { sql } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { TEST_DATABASE_URL } from './env.js';

export function createTestDb() {
  const handle = createDb(TEST_DATABASE_URL);
  return {
    ...handle,
    reset: () =>
      handle.db.execute(
        sql`truncate table deliveries, destinations, changes, snapshots, watch_noise, watches cascade`,
      ),
  };
}
