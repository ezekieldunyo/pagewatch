/**
 * Crawl worker process: `pnpm worker`.
 * Runs the scheduler (queues due watches every minute) and the crawl worker
 * (fetches pages through Context.dev).
 * Real API calls: every job uses credits (about 1 per page).
 */
import { createDeliveryWorker } from './alerts/deliver.js';
import { assertDestinationsSealed } from './alerts/destination-secrets.js';
import { destinationUrlSafety } from './alerts/destinations.js';
import { createDeliverQueue, startSweeper } from './alerts/outbox.js';
import { createSmtpTransport, EmailChannel } from './alerts/email.js';
import { SlackChannel } from './alerts/slack.js';
import { WebhookChannel } from './alerts/webhook.js';
import { loadConfig } from './config.js';
import { ContextDevFetcher } from './contextdev/client.js';
import { CreditLedger } from './credits.js';
import { HostLimiter } from './crawl/host-limit.js';
import { sharedRegexRunner } from './diff/safe-regex.js';
import { createCrawlWorker } from './crawl/worker.js';
import { createDb } from './db/client.js';
import { createBullConnection, createCrawlQueue } from './queue.js';
import { startScheduler } from './scheduler.js';
import { SecretBox } from './security/secret-box.js';

const config = loadConfig();
const { db, close: closeDb } = createDb(config.DATABASE_URL);
const secrets = SecretBox.fromBase64(config.SECRETS_ENCRYPTION_KEY);
await assertDestinationsSealed(db);
const connection = createBullConnection(config.REDIS_URL);
const queue = createCrawlQueue(connection);
const deliverQueue = createDeliverQueue(connection);
const fetcher = new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY });
const credits = new CreditLedger(connection, config.DAILY_CREDIT_BUDGET);

// Context.dev's concurrency limit is per org, so cap it across every worker
// process, not just this one. Stored in Redis by BullMQ.
await queue.setGlobalConcurrency(config.CONTEXTDEV_MAX_CONCURRENT);

const worker = createCrawlWorker(
  {
    db,
    fetcher,
    queue,
    hostLimiter: new HostLimiter(connection, { perHost: config.PER_HOST_CONCURRENCY }),
    credits,
    deliverQueue,
  },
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
    `${config.CONTEXTDEV_REQUESTS_PER_MINUTE} requests/min, ` +
    `${config.PER_HOST_CONCURRENCY} per host, ` +
    `daily budget ${config.DAILY_CREDIT_BUDGET} credits)`,
);

// Alerts: sends outbox rows to webhooks, Slack and email.
if (config.DEV_ALLOW_PRIVATE_DESTINATIONS) {
  console.warn(
    'worker: DEV_ALLOW_PRIVATE_DESTINATIONS is on: alerts may go to localhost and private ' +
      'addresses. Never use this in production.',
  );
}
const smtp = createSmtpTransport(config.SMTP_URL);
const urlSafety = destinationUrlSafety(config.DEV_ALLOW_PRIVATE_DESTINATIONS);
const deliveryWorker = createDeliveryWorker(
  {
    db,
    secrets,
    publicUrl: config.PUBLIC_URL,
    channels: {
      webhook: new WebhookChannel({ urlSafety }),
      slack: new SlackChannel(),
      email: new EmailChannel(smtp, config.EMAIL_FROM),
    },
  },
  { connection, concurrency: config.DELIVERY_CONCURRENCY },
);
deliveryWorker.on('error', (err) => console.error('delivery worker error:', err));

// Safe to run in every worker process: a Postgres advisory lock lets only one
// scheduler tick run at a time.
const stopScheduler = startScheduler({ db, queue, credits });
// Re-queues alert deliveries whose job never got queued or was lost.
const stopSweeper = startSweeper(db, deliverQueue);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.info(`worker: ${signal} received, finishing current jobs...`);
  await stopScheduler();
  stopSweeper();
  // close() stops taking new jobs and waits for the active ones to finish.
  await worker.close();
  await deliveryWorker.close();
  smtp.close();
  await queue.close();
  await deliverQueue.close();
  await sharedRegexRunner().close();
  await closeDb();
  connection.disconnect();
  console.info('worker: stopped');
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
