import { sql } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { SecretBox } from '../src/security/secret-box.js';
import { TEST_DATABASE_URL, TEST_SECRETS_KEY } from './env.js';

/** The SecretBox every test uses, with the fixed test key. */
export const testSecrets = SecretBox.fromBase64(TEST_SECRETS_KEY);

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
