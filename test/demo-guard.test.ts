/**
 * Demo watches (from `pnpm seed:demo`) point at fictional pages and must never
 * reach Context.dev, whatever path tries: scheduler, worker, "check now",
 * re-activating, or a direct crawl.
 */
import { eq } from 'drizzle-orm';
import type { Job, Queue } from 'bullmq';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { FakeFetcher } from '../src/contextdev/fake.js';
import { crawlWatch, DemoWatchNotCrawlable, takeSnapshot } from '../src/crawl/snapshot.js';
import { createCrawlProcessor } from '../src/crawl/worker.js';
import { CreditLedger } from '../src/credits.js';
import { snapshots, watches } from '../src/db/schema.js';
import { seedDemo } from '../src/demo/seed.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';
import { createBullConnection, createCrawlQueue, type CrawlJobData } from '../src/queue.js';
import { schedulerTick } from '../src/scheduler.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps, testSecrets } from './helpers.js';

const PREFIX = 'pagewatch-test-demo';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createCrawlQueue(connection, PREFIX);
const credits = new CreditLedger(connection, 30, { keyPrefix: 'pagewatch-test:demo-credits:' });
const app = buildApp({ db, redis: connection, ...testAppDeps(), crawlQueue: queue, credits });
const api = authed(app);
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

beforeEach(async () => {
  await reset();
  await queue.obliterate({ force: true });
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await app.close();
  await sharedRegexRunner().close();
  connection.disconnect();
  await close();
});

/** The worst case: a demo row that is somehow active and due right now. */
async function activeDemoWatch() {
  const [w] = await db
    .insert(watches)
    .values({ url: 'https://example.com/', active: true, isDemo: true })
    .returning();
  return w!;
}

describe('demo watches are never crawled', () => {
  it('seedDemo stores them inactive and flagged', async () => {
    const { watchIds } = await seedDemo(db, testSecrets);
    const rows = await db.select().from(watches);
    expect(rows).toHaveLength(watchIds.length);
    for (const w of rows) expect(w).toMatchObject({ active: false, isDemo: true });
  });

  it('the scheduler skips a demo watch even when it is active and due', async () => {
    await activeDemoWatch();
    const [real] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
    const result = await schedulerTick({ db, queue, log: quiet });
    expect(result).toMatchObject({ due: 1, enqueued: 1 });
    expect((await queue.getJobs(['waiting'])).map((j) => j.data.watchId)).toEqual([real!.id]);
  });

  it('crawlWatch refuses before calling the fetcher', async () => {
    const w = await activeDemoWatch();
    const fetcher = new FakeFetcher();
    await expect(crawlWatch(db, fetcher, w.id)).rejects.toBeInstanceOf(DemoWatchNotCrawlable);
    await expect(takeSnapshot(db, fetcher, w.id)).rejects.toBeInstanceOf(DemoWatchNotCrawlable);
    expect(fetcher.calls).toEqual([]);
    expect(await db.select().from(snapshots)).toEqual([]);
    const [row] = await db.select().from(watches).where(eq(watches.id, w.id));
    expect(row!.lastStatus).toBeNull(); // not recorded as a failure
  });

  it('the worker skips a queued demo watch without fetching', async () => {
    const w = await activeDemoWatch();
    const fetcher = new FakeFetcher();
    const process = createCrawlProcessor({
      db,
      fetcher,
      queue: { rateLimit: vi.fn(async () => {}) } as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    const job = { data: { watchId: w.id }, attemptsMade: 0, opts: { attempts: 3 } };
    expect(await process(job as Job<CrawlJobData>)).toEqual({ skipped: 'demo_watch' });
    expect(fetcher.calls).toEqual([]);
  });

  it('the API refuses "check now" and re-activating a demo watch', async () => {
    const w = await activeDemoWatch();
    const check = await api({ method: 'POST', url: `/api/watches/${w.id}/check` });
    expect(check.statusCode).toBe(409);
    expect(check.json()).toMatchObject({ error: 'demo_watch' });
    expect(await queue.count()).toBe(0);

    const resume = await api({
      method: 'PATCH',
      url: `/api/watches/${w.id}`,
      payload: { active: true },
    });
    expect(resume.statusCode).toBe(409);
    // Other edits (and pausing) still work.
    const pause = await api({
      method: 'PATCH',
      url: `/api/watches/${w.id}`,
      payload: { active: false, label: 'Demo' },
    });
    expect(pause.statusCode).toBe(200);
    expect(pause.json()).toMatchObject({ active: false, isDemo: true, label: 'Demo' });
  });
});
