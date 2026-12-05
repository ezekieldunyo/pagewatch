/**
 * `pnpm seed:demo`: replace the demo watches with a fresh week of history,
 * without calling Context.dev. See src/demo/seed.ts.
 */
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { seedDemo } from '../demo/seed.js';
import { sharedRegexRunner } from '../diff/safe-regex.js';
import { SecretBox } from '../security/secret-box.js';

const config = loadConfig();
if (config.NODE_ENV === 'production') {
  throw new Error('seed:demo writes demo data; refusing to run with NODE_ENV=production.');
}
const { db, close } = createDb(config.DATABASE_URL);
try {
  const { watchIds, changeIds } = await seedDemo(
    db,
    SecretBox.fromBase64(config.SECRETS_ENCRYPTION_KEY),
  );
  console.log(
    [
      `Seeded ${watchIds.length} demo watches with ${changeIds.length} changes (0 Context.dev credits used).`,
      'Run `pnpm dev` + `pnpm dev:web` (or `pnpm build && pnpm start`) and open the dashboard.',
      "Don't run `pnpm worker` on this database: it would crawl the demo URLs for real.",
    ].join('\n'),
  );
} finally {
  await sharedRegexRunner().close();
  await close();
}
