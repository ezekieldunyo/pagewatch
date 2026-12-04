import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const CRAWL_QUEUE = 'crawl';

export type CrawlJobData = { watchId: string };

/** 3 attempts, exponential backoff starting at 10s (10s, 20s). */
export const CRAWL_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  // Keep finished jobs for a day: long enough for the job-ID dedupe of a
  // schedule slot to work, short enough that Redis doesn't grow forever.
  removeOnComplete: { age: 24 * 3600, count: 5_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/**
 * One job per watch per scheduled minute. BullMQ ignores an `add` whose job ID
 * already exists, so enqueuing the same slot twice is a no-op.
 *
 * Dashes, not colons: BullMQ reserves `:` in custom job IDs.
 */
export function crawlJobId(watchId: string, slot: Date): string {
  return `crawl-${watchId}-${Math.floor(slot.getTime() / 60_000)}`;
}

/** BullMQ needs its own connection with `maxRetriesPerRequest: null` (blocking commands). */
export function createBullConnection(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

export function createCrawlQueue(connection: Redis, prefix?: string): Queue<CrawlJobData> {
  return new Queue<CrawlJobData>(CRAWL_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: CRAWL_JOB_OPTIONS,
  });
}

/** Add crawl jobs for one schedule slot. Returns how many were new (not deduped). */
export async function enqueueCrawls(
  queue: Queue<CrawlJobData>,
  watchIds: string[],
  slot: Date,
): Promise<number> {
  if (watchIds.length === 0) return 0;
  const ids = watchIds.map((id) => crawlJobId(id, slot));
  const existing = await Promise.all(ids.map((id) => queue.getJob(id)));
  await queue.addBulk(
    watchIds.map((watchId, i) => ({
      name: 'crawl',
      data: { watchId },
      opts: { ...CRAWL_JOB_OPTIONS, jobId: ids[i]! },
    })),
  );
  return existing.filter((j) => !j).length;
}
