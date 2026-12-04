import { eq, sql } from 'drizzle-orm';
import { Worker, type Job, type Queue } from 'bullmq';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDeliverQueue,
  DELIVER_QUEUE,
  createDeliveriesForChange,
  deliveryJobId,
  enqueueDeliveries,
  sweepStuckDeliveries,
} from '../src/alerts/outbox.js';
import type { PageFetcher } from '../src/contextdev/client.js';
import { detectAndStoreChange } from '../src/crawl/changes.js';
import { crawlWatch } from '../src/crawl/snapshot.js';
import { createCrawlProcessor } from '../src/crawl/worker.js';
import { changes, deliveries, destinations, snapshots, watches } from '../src/db/schema.js';
import { createBullConnection, type CrawlJobData } from '../src/queue.js';
import { TEST_REDIS_URL } from './env.js';
import { createTestDb } from './helpers.js';

const PREFIX = 'pagewatch-test';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createDeliverQueue(connection, PREFIX);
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

async function insertDestination(watchId: string | null, active = true) {
  const [d] = await db
    .insert(destinations)
    .values({ watchId, type: 'webhook', config: { url: 'https://hooks.example.com/' }, active })
    .returning();
  return d!;
}

function pages(...markdown: string[]): PageFetcher {
  let i = 0;
  return {
    fetchPage: async () => ({ markdown: markdown[i++]!, raw: {}, latencyMs: 1, creditsUsed: 1 }),
  };
}

/** Two crawls with different content: one change. */
async function crawlChange(watchId: string) {
  const fetcher = pages('# A\n\nold text', '# A\n\nnew text');
  await crawlWatch(db, fetcher, watchId);
  const { change } = await crawlWatch(db, fetcher, watchId);
  return change!;
}

describe('createDeliveriesForChange (via change detection)', () => {
  it('creates one pending delivery per matching active destination', async () => {
    const w = await insertWatch();
    const other = await insertWatch('https://other.example.com/');
    const global = await insertDestination(null);
    const scoped = await insertDestination(w.id);
    await insertDestination(other.id); // another watch
    await insertDestination(null, false); // inactive

    const change = await crawlChange(w.id);
    const rows = await db.select().from(deliveries).where(eq(deliveries.changeId, change.id));
    expect(rows.map((r) => r.destinationId).sort()).toEqual([global.id, scoped.id].sort());
    expect(rows.every((r) => r.status === 'pending' && r.attempts === 0)).toBe(true);
  });

  it('creates nothing when there is no change', async () => {
    const w = await insertWatch();
    await insertDestination(null);
    const fetcher = pages('# A\n\nsame', '# A\n\nsame');
    await crawlWatch(db, fetcher, w.id);
    await crawlWatch(db, fetcher, w.id);
    expect(await db.select().from(deliveries)).toHaveLength(0);
  });

  it('is written in the same transaction as the change: a rollback loses both', async () => {
    const w = await insertWatch();
    await insertDestination(null);
    const snaps = await db
      .insert(snapshots)
      .values([
        { watchId: w.id, contentMarkdown: '# A\n\none', contentHash: 'h1', latencyMs: 1 },
        { watchId: w.id, contentMarkdown: '# A\n\ntwo', contentHash: 'h2', latencyMs: 1 },
      ])
      .returning();
    await expect(
      db.transaction(async (tx) => {
        const change = await detectAndStoreChange(tx, snaps[0]!, snaps[1]!);
        expect(change).not.toBeNull();
        expect(await tx.select().from(deliveries)).toHaveLength(1);
        throw new Error('crash after saving the change');
      }),
    ).rejects.toThrow('crash');
    expect(await db.select().from(changes)).toHaveLength(0);
    expect(await db.select().from(deliveries)).toHaveLength(0);
  });

  it('does not duplicate deliveries when called twice for one change', async () => {
    const w = await insertWatch();
    await insertDestination(null);
    const change = await crawlChange(w.id);
    expect(await createDeliveriesForChange(db, change)).toEqual([]);
    expect(await db.select().from(deliveries)).toHaveLength(1);
  });
});

describe('enqueueDeliveries', () => {
  it('queues one job per delivery and ignores repeats', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(await enqueueDeliveries(queue, [id])).toBe(1);
    expect(await enqueueDeliveries(queue, [id])).toBe(0);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
    expect((await queue.getJob(deliveryJobId(id)))!.data).toEqual({ deliveryId: id });
  });

  it('replaces a finished job, so a reset delivery can run again', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    await enqueueDeliveries(queue, [id]);
    const worker = new Worker(
      DELIVER_QUEUE,
      async () => {
        throw new Error('gave up');
      },
      { connection: createBullConnection(TEST_REDIS_URL), prefix: PREFIX },
    );
    await new Promise<void>((resolve) => worker.once('failed', () => resolve()));
    await worker.close();
    expect(await (await queue.getJob(deliveryJobId(id)))!.getState()).toBe('failed');

    expect(await enqueueDeliveries(queue, [id])).toBe(1);
    expect(await (await queue.getJob(deliveryJobId(id)))!.getState()).toBe('waiting');
  });
});

describe('sweepStuckDeliveries', () => {
  async function deliveryFor(changeId: string, destinationId: string, values = {}) {
    const [d] = await db
      .insert(deliveries)
      .values({ changeId, destinationId, ...values })
      .returning();
    return d!;
  }

  it('re-queues pending deliveries that are well overdue, and nothing else', async () => {
    const w = await insertWatch();
    const dest = await Promise.all([1, 2, 3, 4, 5].map(() => insertDestination(w.id, false)));
    const change = await crawlChange(w.id);
    const now = new Date();
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);

    const neverQueued = await deliveryFor(change.id, dest[0]!.id);
    await db.execute(
      sql`update deliveries set created_at = ${ago(10).toISOString()}::timestamptz where id = ${neverQueued.id}`,
    );
    const lostRetry = await deliveryFor(change.id, dest[1]!.id, { nextAttemptAt: ago(6) });
    await deliveryFor(change.id, dest[2]!.id); // just created: the crawl worker queues it
    await deliveryFor(change.id, dest[3]!.id, { nextAttemptAt: ago(1) }); // retry barely due
    await deliveryFor(change.id, dest[4]!.id, { status: 'delivered', nextAttemptAt: ago(60) });

    expect(await sweepStuckDeliveries(db, queue, now)).toBe(2);
    const queued = (await queue.getJobs(['waiting'])).map((j) => j.data.deliveryId).sort();
    expect(queued).toEqual([neverQueued.id, lostRetry.id].sort());
    // Running again while the jobs still wait adds nothing.
    expect(await sweepStuckDeliveries(db, queue, now)).toBe(0);
  });
});

describe('crawl worker + outbox', () => {
  it('queues the new change’s deliveries after the crawl commits', async () => {
    const w = await insertWatch();
    await insertDestination(null);
    await insertDestination(w.id);
    const process = createCrawlProcessor({
      db,
      fetcher: pages('# A\n\nold', '# A\n\nnew'),
      queue: {} as Queue<CrawlJobData>,
      deliverQueue: queue,
      log: quiet,
    });
    const job = { data: { watchId: w.id }, attemptsMade: 0, opts: { attempts: 3 } };
    await process(job as Job<CrawlJobData>);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 0 });
    await process(job as Job<CrawlJobData>);
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 2 });
  });
});
