import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { FakeFetcher } from '../src/contextdev/fake.js';
import { CreditLedger } from '../src/credits.js';
import { HostLimiter } from '../src/crawl/host-limit.js';
import { createCrawlWorker } from '../src/crawl/worker.js';
import { snapshots, watches } from '../src/db/schema.js';
import { createBullConnection, createCrawlQueue } from '../src/queue.js';
import { schedulerTick } from '../src/scheduler.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

// End to end, minus the real API: POST /watches -> scheduler tick -> BullMQ
// worker with FakeFetcher -> snapshot row, watch marked ok, credits counted.

const PREFIX = 'pagewatch-test';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createCrawlQueue(connection, PREFIX);
const credits = new CreditLedger(connection, 50, { keyPrefix: 'pagewatch-test:credits:' });
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const urlSafety = {
  resolve: async () => [{ address: '93.184.215.14', family: 4 }],
};

beforeEach(async () => {
  await reset();
  await queue.obliterate({ force: true });
  const keys = await connection.keys('pagewatch-test:*:*');
  if (keys.length) await connection.del(...keys);
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await close();
});

describe('crawl pipeline', () => {
  it('creates a watch, schedules it, crawls it and stores a snapshot', async () => {
    const app = buildApp({ db, ...testAppDeps(), redis: connection, urlSafety, credits });
    const created = await authed(app)({
      method: 'POST',
      url: '/api/watches',
      payload: { url: 'https://example.com/', intervalMinutes: 15 },
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();

    const tick = await schedulerTick({ db, queue, credits, log: quiet });
    expect(tick).toMatchObject({ status: 'ok', enqueued: 1 });

    const fetcher = new FakeFetcher();
    const worker = createCrawlWorker(
      {
        db,
        fetcher,
        queue,
        credits,
        hostLimiter: new HostLimiter(connection, {
          perHost: 1,
          keyPrefix: 'pagewatch-test:host:',
        }),
        log: quiet,
      },
      { connection, concurrency: 2, requestsPerMinute: 10, prefix: PREFIX },
    );
    try {
      await new Promise((resolve, reject) => {
        worker.once('completed', resolve);
        worker.once('failed', (_job, err) => reject(err));
      });
    } finally {
      await worker.close();
    }

    expect(fetcher.calls).toEqual(['https://example.com/']);
    const rows = await db.select().from(snapshots).where(eq(snapshots.watchId, id));
    expect(rows).toHaveLength(1);
    const [watch] = await db.select().from(watches).where(eq(watches.id, id));
    expect(watch).toMatchObject({ lastStatus: 'ok', lastError: null });
    expect((await credits.status()).used).toBe(1);

    // Credits on /health are shown to a logged-in admin only.
    const health = await authed(app)({ method: 'GET', url: '/health' });
    expect(health.json().credits).toMatchObject({ used: 1, remaining: 49 });
    await app.close();

    // Just checked: the next tick has nothing to do.
    expect(await schedulerTick({ db, queue, credits, log: quiet })).toMatchObject({ due: 0 });
  });
});
