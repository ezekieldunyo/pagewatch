import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import type { Job, Queue } from 'bullmq';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFetcher } from '../src/contextdev/fake.js';
import { HostLimiter } from '../src/crawl/host-limit.js';
import { createCrawlProcessor } from '../src/crawl/worker.js';
import { watches } from '../src/db/schema.js';
import { createBullConnection, createCrawlQueue, type CrawlJobData } from '../src/queue.js';
import { SCHEDULER_LOCK_KEY, schedulerTick } from '../src/scheduler.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './env.js';
import { createTestDb } from './helpers.js';

const PREFIX = 'pagewatch-test';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createCrawlQueue(connection, PREFIX);
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const NOW = new Date('2026-12-04T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

beforeEach(async () => {
  await reset();
  await queue.obliterate({ force: true });
  const keys = await connection.keys('pagewatch-test:host:*');
  if (keys.length) await connection.del(...keys);
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await close();
});

async function insertWatch(values: Partial<typeof watches.$inferInsert> = {}) {
  const [w] = await db
    .insert(watches)
    .values({ url: 'https://example.com/', intervalMinutes: 60, ...values })
    .returning();
  return w!;
}

const queuedWatchIds = async () =>
  (await queue.getJobs(['waiting', 'delayed'])).map((j) => j.data.watchId).sort();

describe('schedulerTick', () => {
  it('queues exactly the due watches', async () => {
    const never = await insertWatch();
    const old = await insertWatch({ lastCheckedAt: minutesAgo(61) });
    const onTheDot = await insertWatch({ lastCheckedAt: minutesAgo(60) });
    await insertWatch({ lastCheckedAt: minutesAgo(30) }); // not due yet
    await insertWatch({ active: false }); // paused
    await insertWatch({ lastEnqueuedAt: minutesAgo(5) }); // queued, still waiting/retrying

    const result = await schedulerTick({ db, queue, log: quiet }, NOW);

    expect(result).toEqual({ status: 'ok', due: 3, enqueued: 3, heldForBudget: 0 });
    expect(await queuedWatchIds()).toEqual([never.id, old.id, onTheDot.id].sort());
    const [row] = await db.select().from(watches).where(eq(watches.id, never.id));
    expect(row!.lastEnqueuedAt).toEqual(NOW);
  });

  it('does not queue the same watch again on the next tick', async () => {
    await insertWatch();
    await schedulerTick({ db, queue, log: quiet }, NOW);
    const second = await schedulerTick({ db, queue, log: quiet }, new Date(NOW.getTime() + 60_000));
    expect(second).toEqual({ status: 'ok', due: 0, enqueued: 0, heldForBudget: 0 });
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
  });

  it('queues again once the interval has passed', async () => {
    await insertWatch({ intervalMinutes: 15 });
    await schedulerTick({ db, queue, log: quiet }, NOW);
    const later = await schedulerTick(
      { db, queue, log: quiet },
      new Date(NOW.getTime() + 15 * 60_000),
    );
    expect(later).toMatchObject({ enqueued: 1 });
  });

  it('skips the tick while another scheduler holds the lock', async () => {
    await insertWatch();
    const other = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
    try {
      await other`select pg_advisory_lock(${SCHEDULER_LOCK_KEY})`;
      expect(await schedulerTick({ db, queue, log: quiet }, NOW)).toEqual({ status: 'locked' });
      expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 0 });
      await other`select pg_advisory_unlock(${SCHEDULER_LOCK_KEY})`;
      expect(await schedulerTick({ db, queue, log: quiet }, NOW)).toMatchObject({ enqueued: 1 });
    } finally {
      await other.end({ timeout: 5 });
    }
  });

  it('two schedulers ticking at once queue each watch once', async () => {
    for (let i = 0; i < 5; i++) await insertWatch({ url: `https://s${i}.example.com/` });
    const results = await Promise.all([
      schedulerTick({ db, queue, log: quiet }, NOW),
      schedulerTick({ db, queue, log: quiet }, NOW),
    ]);
    const total = results.reduce((n, r) => n + (r.status === 'ok' ? r.enqueued : 0), 0);
    expect(total).toBe(5);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 5 });
  });
});

describe('HostLimiter', () => {
  it('allows N concurrent leases per host', async () => {
    const limiter = new HostLimiter(connection, { perHost: 1, keyPrefix: 'pagewatch-test:host:' });
    expect(await limiter.acquire('example.com', 'job-1')).toBe(true);
    expect(await limiter.acquire('example.com', 'job-2')).toBe(false);
    expect(await limiter.acquire('EXAMPLE.com', 'job-2')).toBe(false);
    expect(await limiter.acquire('other.example.org', 'job-3')).toBe(true);
    // Re-acquiring your own lease is fine (e.g. a retried job).
    expect(await limiter.acquire('example.com', 'job-1')).toBe(true);
    await limiter.release('example.com', 'job-1');
    expect(await limiter.acquire('example.com', 'job-2')).toBe(true);
  });

  it('honours a higher per-host limit', async () => {
    const limiter = new HostLimiter(connection, { perHost: 2, keyPrefix: 'pagewatch-test:host:' });
    expect(await limiter.acquire('example.com', 'a')).toBe(true);
    expect(await limiter.acquire('example.com', 'b')).toBe(true);
    expect(await limiter.acquire('example.com', 'c')).toBe(false);
  });

  it('reclaims a lease whose holder died', async () => {
    let now = 1_000_000;
    const limiter = new HostLimiter(connection, {
      perHost: 1,
      leaseMs: 120_000,
      keyPrefix: 'pagewatch-test:host:',
      now: () => now,
    });
    expect(await limiter.acquire('example.com', 'crashed')).toBe(true);
    now += 119_000;
    expect(await limiter.acquire('example.com', 'next')).toBe(false);
    now += 2_000;
    expect(await limiter.acquire('example.com', 'next')).toBe(true);
  });
});

describe('crawl processor with a host limit', () => {
  it('delays the job without fetching when its host is busy', async () => {
    const w = await insertWatch();
    const limiter = new HostLimiter(connection, { perHost: 1, keyPrefix: 'pagewatch-test:host:' });
    await limiter.acquire('example.com', 'someone-else');
    const fetcher = new FakeFetcher();
    const moveToDelayed = vi.fn(async () => {});
    const job = {
      id: 'job-1',
      data: { watchId: w.id },
      attemptsMade: 0,
      opts: { attempts: 3 },
      moveToDelayed,
    } as unknown as Job<CrawlJobData>;
    const process = createCrawlProcessor({
      db,
      fetcher,
      queue: {} as Queue<CrawlJobData>,
      hostLimiter: limiter,
      log: quiet,
    });

    await expect(process(job, 'token')).rejects.toMatchObject({ name: 'DelayedError' });
    expect(fetcher.calls).toEqual([]);
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'token');

    // Once the host is free, the job runs and releases its slot afterwards.
    await limiter.release('example.com', 'someone-else');
    expect(await process(job, 'token')).toEqual({ snapshotId: expect.any(String), changeId: null });
    expect(await limiter.acquire('example.com', 'after')).toBe(true);
  });
});
