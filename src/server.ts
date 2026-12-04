import { buildApp } from './api/app.js';
import { loadConfig } from './config.js';
import { CreditLedger } from './credits.js';
import { createDb } from './db/client.js';
import { createRedis } from './redis.js';

const config = loadConfig();
const { db, close: closeDb } = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
redis.on('error', (err) => app.log.warn({ err }, 'redis error'));

const credits = new CreditLedger(redis, config.DAILY_CREDIT_BUDGET);

const app = buildApp({ db, redis, credits }, { logger: true });

async function shutdown(signal: string) {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await closeDb();
  redis.disconnect();
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: '0.0.0.0' });
