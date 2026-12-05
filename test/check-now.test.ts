import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { CreditLedger } from '../src/credits.js';
import { changes, snapshots, watches } from '../src/db/schema.js';
import { createBullConnection, createCrawlQueue } from '../src/queue.js';
import { WatchSchema } from '../src/shared/api.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

const PREFIX = 'pagewatch-test-check';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const crawlQueue = createCrawlQueue(connection, PREFIX);
const credits = new CreditLedger(connection, 3, { keyPrefix: 'pagewatch-test:check-credits:' });
const app = buildApp({ db, redis: connection, ...testAppDeps(), crawlQueue, credits });
const api = authed(app);

beforeEach(async () => {
  await reset();
  await crawlQueue.obliterate({ force: true });
  await connection.del(`pagewatch-test:check-credits:${new Date().toISOString().slice(0, 10)}`);
});
afterAll(async () => {
  await crawlQueue.obliterate({ force: true });
  await crawlQueue.close();
  await app.close();
  connection.disconnect();
  await close();
});

const insertWatch = async () =>
  (await db.insert(watches).values({ url: 'https://example.com/' }).returning())[0]!;

describe('POST /api/watches/:id/check', () => {
  afterEach(() => vi.useRealTimers());

  it('queues one crawl and reports the estimated cost and remaining budget', async () => {
    // Crawl job ids are per minute: pin the clock mid-minute so both clicks
    // land in the same slot (otherwise this flakes near a minute boundary).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 16)}:30.000Z`));
    const w = await insertWatch();
    const res = await api({ method: 'POST', url: `/api/watches/${w.id}/check` });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({
      queued: true,
      estimatedCredits: 1,
      credits: { remaining: 3, budget: 3 },
    });
    expect(await crawlQueue.count()).toBe(1);

    // A second click in the same minute doesn't queue a second crawl.
    const again = await api({ method: 'POST', url: `/api/watches/${w.id}/check` });
    expect(again.json()).toMatchObject({ queued: false });
    expect(await crawlQueue.count()).toBe(1);
  });

  it('refuses when the daily credit budget is spent', async () => {
    const w = await insertWatch();
    await credits.record(3);
    const res = await api({ method: 'POST', url: `/api/watches/${w.id}/check` });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'budget_exhausted' });
    expect(await crawlQueue.count()).toBe(0);
  });

  it('404s an unknown watch', async () => {
    const res = await api({
      method: 'POST',
      url: '/api/watches/00000000-0000-4000-8000-000000000000/check',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /api/watches', () => {
  it('counts changes from the last 7 days only, and matches the shared schema', async () => {
    const w = await insertWatch();
    const [a, b] = await db
      .insert(snapshots)
      .values([
        { watchId: w.id, contentMarkdown: 'a', contentHash: 'a', latencyMs: 1 },
        { watchId: w.id, contentMarkdown: 'b', contentHash: 'b', latencyMs: 1 },
      ])
      .returning();
    const day = 24 * 3600 * 1000;
    const change = (daysAgo: number) => ({
      watchId: w.id,
      fromSnapshotId: a!.id,
      toSnapshotId: b!.id,
      summary: 's',
      detectedAt: new Date(Date.now() - daysAgo * day),
    });
    await db.insert(changes).values([change(1), change(6), change(8), change(30)]);

    const res = await api({ method: 'GET', url: '/api/watches' });
    const [dto] = res.json().watches;
    expect(WatchSchema.parse(dto).changesLast7Days).toBe(2);
  });
});
