import { loadConfig } from '../config.js';
import { ContextDevFetcher } from '../contextdev/client.js';
import { createDb } from '../db/client.js';
import { takeSnapshot } from '../crawl/snapshot.js';

const watchId = process.argv[2];
if (!watchId) {
  console.error('Usage: pnpm fetch-once <watchId>');
  process.exit(1);
}

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);
const fetcher = new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY });

console.warn('This makes a REAL Context.dev API call and uses credits (about 1 per fetch).');
try {
  const { snapshot, change } = await takeSnapshot(db, fetcher, watchId);
  console.log(`Saved snapshot ${snapshot.id}`);
  console.log(`  markdown: ${snapshot.contentMarkdown.length} chars`);
  console.log(`  sha256:   ${snapshot.contentHash}`);
  console.log(`  latency:  ${snapshot.latencyMs} ms`);
  console.log(`  credits:  ${snapshot.creditsUsed ?? 'not reported'}`);
  console.log(`  change:   ${change ? change.summary : 'none'}`);
} catch (err) {
  console.error(`fetch-once failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await close();
}
