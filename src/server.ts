import { assertDestinationsSealed } from './alerts/destination-secrets.js';
import { destinationUrlSafety } from './alerts/destinations.js';
import { createSmtpTransport, EmailChannel } from './alerts/email.js';
import { createDeliverQueue } from './alerts/outbox.js';
import { SlackChannel } from './alerts/slack.js';
import { WebhookChannel } from './alerts/webhook.js';
import { buildApp } from './api/app.js';
import { loadConfig } from './config.js';
import { CreditLedger } from './credits.js';
import { createDb } from './db/client.js';
import { createBullConnection } from './queue.js';
import { createRedis } from './redis.js';
import { SecretBox } from './security/secret-box.js';

const config = loadConfig();
const { db, close: closeDb } = createDb(config.DATABASE_URL);
const secrets = SecretBox.fromBase64(config.SECRETS_ENCRYPTION_KEY);
await assertDestinationsSealed(db);
const redis = createRedis(config.REDIS_URL);
redis.on('error', (err) => app.log.warn({ err }, 'redis error'));

const credits = new CreditLedger(redis, config.DAILY_CREDIT_BUDGET);

// Alerts: the API sends test alerts itself and queues manual retries.
const bullConnection = createBullConnection(config.REDIS_URL);
const deliverQueue = createDeliverQueue(bullConnection);
const smtp = createSmtpTransport(config.SMTP_URL);
const destinationSafety = destinationUrlSafety(config.DEV_ALLOW_PRIVATE_DESTINATIONS);
const channels = {
  webhook: new WebhookChannel({ urlSafety: destinationSafety }),
  slack: new SlackChannel(),
  email: new EmailChannel(smtp, config.EMAIL_FROM),
};

const app = buildApp(
  { db, secrets, redis, credits, destinationUrlSafety: destinationSafety, channels, deliverQueue },
  { logger: true },
);
if (config.DEV_ALLOW_PRIVATE_DESTINATIONS) {
  app.log.warn('DEV_ALLOW_PRIVATE_DESTINATIONS is on: never use this in production');
}

async function shutdown(signal: string) {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await deliverQueue.close();
  bullConnection.disconnect();
  smtp.close();
  await closeDb();
  redis.disconnect();
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: '0.0.0.0' });
