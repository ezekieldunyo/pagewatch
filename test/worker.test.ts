import { eq } from 'drizzle-orm';
import type { Job, Queue } from 'bullmq';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageFetcher } from '../src/contextdev/client.js';
import { AuthError, FetchFailed, RateLimited } from '../src/contextdev/errors.js';
import { FakeFetcher } from '../src/contextdev/fake.js';
import { assertSnapshotSize, MAX_SNAPSHOT_BYTES } from '../src/crawl/snapshot.js';
import { createCrawlProcessor, createCrawlWorker } from '../src/crawl/worker.js';
import type { CreditLedger } from '../src/credits.js';
import { snapshots, watches } from '../src/db/schema.js';
import {
  createBullConnection,
  createCrawlQueue,
  crawlJobId,
  enqueueCrawls,
  type CrawlJobData,
} from '../src/queue.js';
import { TEST_REDIS_URL } from './env.js';
import { createTestDb } from './helpers.js';

const PREFIX = 'pagewatch-test';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createCrawlQueue(connection, PREFIX);
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

beforeEach(async () => {
  await reset();
  await queue.obliterate({ force: true });
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await close();
});

async function insertWatch(url = 'https://example.com/') {
  const [w] = await db.insert(watches).values({ url }).returning();
  return w!;
}

const watchRow = async (id: string) =>
  (await db.select().from(watches).where(eq(watches.id, id)))[0]!;

/** A stand-in for a BullMQ job, for calling the processor directly. */
function fakeJob(watchId: string, attemptsMade = 0) {
  return { data: { watchId }, attemptsMade, opts: { attempts: 3 } } as Job<CrawlJobData>;
}

function failingFetcher(err: Error): PageFetcher {
  return { fetchPage: async () => Promise.reject(err) };
}

describe('crawlJobId', () => {
  it('is stable within a minute and changes between minutes', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const a = crawlJobId(id, new Date('2026-12-04T10:00:05Z'));
    expect(a).toBe(crawlJobId(id, new Date('2026-12-04T10:00:59Z')));
    expect(a).not.toBe(crawlJobId(id, new Date('2026-12-04T10:01:00Z')));
    expect(a).not.toContain(':');
  });
});

describe('enqueueCrawls', () => {
  it('ignores a duplicate enqueue for the same slot', async () => {
    const w = await insertWatch();
    const slot = new Date('2026-12-04T10:00:00Z');
    expect(await enqueueCrawls(queue, [w.id], slot)).toBe(1);
    expect(await enqueueCrawls(queue, [w.id], new Date('2026-12-04T10:00:30Z'))).toBe(0);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
    // A later slot is a new job.
    expect(await enqueueCrawls(queue, [w.id], new Date('2026-12-04T10:15:00Z'))).toBe(1);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 2 });
  });
});

describe('assertSnapshotSize', () => {
  const result = (markdown: string, raw: unknown = {}) => ({
    markdown,
    raw,
    latencyMs: 1,
    creditsUsed: null,
  });

  it('allows a page up to the limit, counted in UTF-8 bytes', () => {
    expect(() => assertSnapshotSize(result('a'.repeat(10)), 10)).not.toThrow();
    // 4 characters, but 12 bytes.
    expect(() => assertSnapshotSize(result('€€€€'), 10)).toThrow(/SnapshotTooLarge|snapshot limit/);
  });

  it('also limits the stored provider response', () => {
    expect(() => assertSnapshotSize(result('ok', { blob: 'x'.repeat(30) }), 10)).toThrow(
      /snapshot limit/,
    );
  });
});

describe('crawl processor', () => {
  const fakeQueue = () => ({ rateLimit: vi.fn(async () => {}) });

  it('stores a snapshot and returns its id', async () => {
    const w = await insertWatch();
    const process = createCrawlProcessor({
      db,
      fetcher: new FakeFetcher(),
      queue: fakeQueue() as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    const result = await process(fakeJob(w.id));
    expect(result).toEqual({ snapshotId: expect.any(String), changeId: null });
    expect((await watchRow(w.id)).lastStatus).toBe('ok');
  });

  it('skips a watch that was deleted while queued', async () => {
    const process = createCrawlProcessor({
      db,
      fetcher: new FakeFetcher(),
      queue: fakeQueue() as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    expect(await process(fakeJob('00000000-0000-4000-8000-000000000000'))).toEqual({
      skipped: 'watch_deleted',
    });
  });

  it('on 429, rate-limits the queue by Retry-After and does not mark the watch', async () => {
    const w = await insertWatch();
    const q = fakeQueue();
    const process = createCrawlProcessor({
      db,
      fetcher: failingFetcher(new RateLimited('slow down', 7, 'RATE_LIMITED')),
      queue: q as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    await expect(process(fakeJob(w.id, 2))).rejects.toThrow('bullmq:rateLimitExceeded');
    expect(q.rateLimit).toHaveBeenCalledWith(7000);
    expect((await watchRow(w.id)).lastStatus).toBeNull();
  });

  it('on 429 without Retry-After, waits a minute', async () => {
    const w = await insertWatch();
    const q = fakeQueue();
    const process = createCrawlProcessor({
      db,
      fetcher: failingFetcher(new RateLimited('slow down', null)),
      queue: q as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    await expect(process(fakeJob(w.id))).rejects.toThrow('bullmq:rateLimitExceeded');
    expect(q.rateLimit).toHaveBeenCalledWith(60_000);
  });

  it('on 402 USAGE_EXCEEDED, pauses crawling for an hour instead of retrying', async () => {
    const w = await insertWatch();
    const q = fakeQueue();
    const process = createCrawlProcessor({
      db,
      fetcher: failingFetcher(new FetchFailed('no credits', 402, 'USAGE_EXCEEDED')),
      queue: q as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    await expect(process(fakeJob(w.id))).rejects.toThrow('bullmq:rateLimitExceeded');
    expect(q.rateLimit).toHaveBeenCalledWith(3_600_000);
  });

  it('does not retry AuthError and marks the watch at once', async () => {
    const w = await insertWatch();
    const process = createCrawlProcessor({
      db,
      fetcher: failingFetcher(new AuthError('bad key', 401)),
      queue: fakeQueue() as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    await expect(process(fakeJob(w.id))).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(await watchRow(w.id)).toMatchObject({ lastStatus: 'error', lastError: /AuthError/ });
  });

  it('refuses a page over the snapshot size limit: no snapshot, no retry, credits counted', async () => {
    const w = await insertWatch();
    const huge = 'a'.repeat(MAX_SNAPSHOT_BYTES + 1);
    const record = vi.fn(async () => {});
    const process = createCrawlProcessor({
      db,
      fetcher: {
        fetchPage: async () => ({ markdown: huge, raw: {}, latencyMs: 5, creditsUsed: 1 }),
      },
      queue: fakeQueue() as unknown as Queue<CrawlJobData>,
      credits: { record } as unknown as CreditLedger,
      log: quiet,
    });
    await expect(process(fakeJob(w.id))).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(await watchRow(w.id)).toMatchObject({
      lastStatus: 'error',
      lastError: expect.stringMatching(/SnapshotTooLarge: .*over the 2 MiB snapshot limit/),
    });
    expect(await db.select().from(snapshots).where(eq(snapshots.watchId, w.id))).toEqual([]);
    expect(record).toHaveBeenCalledWith(1);
  });

  it('marks the watch only after the final attempt', async () => {
    const w = await insertWatch();
    const process = createCrawlProcessor({
      db,
      fetcher: failingFetcher(new FetchFailed('boom', 500)),
      queue: fakeQueue() as unknown as Queue<CrawlJobData>,
      log: quiet,
    });
    await expect(process(fakeJob(w.id, 0))).rejects.toThrow('boom');
    expect((await watchRow(w.id)).lastStatus).toBeNull();
    await expect(process(fakeJob(w.id, 2))).rejects.toThrow('boom');
    expect(await watchRow(w.id)).toMatchObject({
      lastStatus: 'error',
      lastError: 'FetchFailed: boom',
    });
  });
});

describe('crawl worker (BullMQ, real Redis)', () => {
  it('processes a queued job into a snapshot', async () => {
    const w = await insertWatch();
    const worker = createCrawlWorker(
      { db, fetcher: new FakeFetcher(), queue, log: quiet },
      { connection, concurrency: 2, requestsPerMinute: 10, prefix: PREFIX },
    );
    try {
      const done = new Promise((resolve, reject) => {
        worker.once('completed', resolve);
        worker.once('failed', (_job, err) => reject(err));
      });
      await enqueueCrawls(queue, [w.id], new Date());
      await done;
      expect(await db.select().from(snapshots).where(eq(snapshots.watchId, w.id))).toHaveLength(1);
    } finally {
      await worker.close();
    }
  });

  it('retries a failing job 3 times, then marks the watch as error', async () => {
    const w = await insertWatch();
    let calls = 0;
    const fetcher: PageFetcher = {
      fetchPage: async () => {
        calls++;
        throw new FetchFailed('upstream 503', 503);
      },
    };
    const worker = createCrawlWorker(
      { db, fetcher, queue, log: quiet },
      { connection, concurrency: 1, requestsPerMinute: 100, prefix: PREFIX },
    );
    try {
      const failedForGood = new Promise<void>((resolve) => {
        worker.on('failed', (job) => {
          if (job && job.attemptsMade >= 3) resolve();
        });
      });
      await queue.add(
        'crawl',
        { watchId: w.id },
        { jobId: 'retry-test', attempts: 3, backoff: { type: 'fixed', delay: 10 } },
      );
      await failedForGood;
      expect(calls).toBe(3);
      expect((await watchRow(w.id)).lastStatus).toBe('error');
    } finally {
      await worker.close();
    }
  });
});
