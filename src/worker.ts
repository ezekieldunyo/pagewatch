/**
 * Crawl worker process: `pnpm worker`.
 * Pulls crawl jobs from Redis and fetches pages through Context.dev.
 * Real API calls: every job uses credits (about 1 per page).
 */
import { loadConfig } from './config.js';
import { ContextDevFetcher } from './contextdev/client.js';
import { createCrawlWorker } from './crawl/worker.js';
import { createDb } from './db/client.js';
import { createBullConnection, createCrawlQueue } from './queue.js';

const config = loadConfig();
const { db, close: closeDb } = createDb(config.DATABASE_URL);
const connection = createBullConnection(config.REDIS_URL);
const queue = createCrawlQueue(connection);
const fetcher = new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY });

// Context.dev's concurrency limit is per org, so cap it across every worker
// process, not just this one. Stored in Redis by BullMQ.
await queue.setGlobalConcurrency(config.CONTEXTDEV_MAX_CONCURRENT);

const worker = createCrawlWorker(
  { db, fetcher, queue },
  {
    connection,
    concurrency: Math.min(config.WORKER_CONCURRENCY, config.CONTEXTDEV_MAX_CONCURRENT),
    requestsPerMinute: config.CONTEXTDEV_REQUESTS_PER_MINUTE,
  },
);
worker.on('error', (err) => console.error('worker error:', err));
console.info(
  `worker: started (concurrency ${worker.concurrency}, ` +
    `global max ${config.CONTEXTDEV_MAX_CONCURRENT}, ` +
    `${config.CONTEXTDEV_REQUESTS_PER_MINUTE} requests/min)`,
);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.info(`worker: ${signal} received, finishing current jobs...`);
  // close() stops taking new jobs and waits for the active ones to finish.
  await worker.close();
  await queue.close();
  await closeDb();
  connection.disconnect();
  console.info('worker: stopped');
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
