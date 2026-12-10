import { DelayedError, UnrecoverableError, Worker, type Job, type Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { enqueueDeliveriesForChange, type DeliverJobData } from '../alerts/outbox.js';
import type { PageFetcher } from '../contextdev/client.js';
import { AuthError, FetchFailed, RateLimited } from '../contextdev/errors.js';
import type { CreditLedger } from '../credits.js';
import type { Db } from '../db/client.js';
import { watches } from '../db/schema.js';
import { CRAWL_QUEUE, type CrawlJobData } from '../queue.js';
import type { HostLimiter } from './host-limit.js';
import {
  crawlWatch,
  DemoWatchNotCrawlable,
  recordCrawlFailure,
  SnapshotTooLarge,
  WatchNotFound,
} from './snapshot.js';

/** Wait this long after a 429 that came without a Retry-After header. */
const DEFAULT_RATE_LIMIT_MS = 60_000;
/** Out of credits (402): stop calling the API for an hour, then try again. */
const OUT_OF_CREDITS_PAUSE_MS = 60 * 60_000;
/** When a job's host is busy, look again after this long (plus jitter). */
const HOST_BUSY_DELAY_MS = 5_000;

export type CrawlResult =
  { snapshotId: string; changeId: string | null } | { skipped: 'watch_deleted' | 'demo_watch' };

export type CrawlWorkerDeps = {
  db: Db;
  fetcher: PageFetcher;
  /** The crawl queue, used to apply a queue-wide rate limit after a 429. */
  queue: Queue<CrawlJobData>;
  /** Politeness: caps concurrent jobs per hostname. Optional so unit tests can skip it. */
  hostLimiter?: HostLimiter;
  /** Records the credits each fetch used, for the daily budget. */
  credits?: CreditLedger;
  /** Alert queue: deliveries for a new change are queued here after the crawl commits. */
  deliverQueue?: Queue<DeliverJobData>;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
};

/**
 * The job handler, separate from the Worker so tests can call it directly.
 *
 * Failure policy:
 * - `RateLimited` (429): pause the whole queue for Retry-After seconds and put
 *   the job back without using up an attempt.
 * - `FetchFailed` with `USAGE_EXCEEDED` (402): same, but for an hour. Retrying
 *   sooner can't succeed and would only add noise.
 * - `AuthError`: no retry, a bad key won't fix itself.
 * - Anything else: retried by BullMQ (3 attempts, exponential backoff).
 * - The watch is marked `error` only when the failure is final.
 *
 * Before fetching, the job takes a per-host slot. If the host is busy, the job
 * goes back to the delayed set without using an attempt.
 */
export function createCrawlProcessor(deps: CrawlWorkerDeps) {
  const log = deps.log ?? console;

  return async (job: Job<CrawlJobData>, token?: string): Promise<CrawlResult> => {
    const { watchId } = job.data;
    const [watch] = await deps.db
      .select({ url: watches.url })
      .from(watches)
      .where(eq(watches.id, watchId));
    if (!watch) return { skipped: 'watch_deleted' };

    const host = new URL(watch.url).hostname;
    const holder = job.id ?? watchId;
    if (deps.hostLimiter && !(await deps.hostLimiter.acquire(host, holder))) {
      const delay = HOST_BUSY_DELAY_MS + Math.floor(Math.random() * HOST_BUSY_DELAY_MS);
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError(`host ${host} is busy`);
    }

    try {
      const { snapshot, change } = await crawlWatch(deps.db, deps.fetcher, watchId);
      // If the API didn't report a cost, assume 1 (the documented scrape price).
      await deps.credits?.record(snapshot.creditsUsed ?? 1);
      log.info(
        `crawl ${watchId}: snapshot ${snapshot.id}, ${snapshot.latencyMs} ms, ` +
          `credits used: ${snapshot.creditsUsed ?? 'not reported'}, ` +
          (change ? `CHANGED: ${change.summary}` : 'no meaningful change'),
      );
      if (change && deps.deliverQueue) {
        // Best effort: the deliveries are already committed, and the sweeper
        // queues them later if this fails.
        try {
          await enqueueDeliveriesForChange(deps.db, deps.deliverQueue, change.id);
        } catch (err) {
          log.warn(`crawl ${watchId}: could not queue alerts, the sweeper will: ${String(err)}`);
        }
      }
      return { snapshotId: snapshot.id, changeId: change?.id ?? null };
    } catch (err) {
      if (err instanceof WatchNotFound) {
        // Deleted while queued. Nothing to mark, nothing to retry.
        return { skipped: 'watch_deleted' };
      }
      if (err instanceof DemoWatchNotCrawlable) {
        log.warn(`crawl ${watchId}: demo watch, skipped (no API call made)`);
        return { skipped: 'demo_watch' };
      }
      if (err instanceof RateLimited) {
        const ms = err.retryAfterSeconds ? err.retryAfterSeconds * 1000 : DEFAULT_RATE_LIMIT_MS;
        log.warn(`crawl ${watchId}: Context.dev rate limit, pausing the queue for ${ms} ms`);
        await deps.queue.rateLimit(ms);
        throw Worker.RateLimitError();
      }
      if (err instanceof FetchFailed && err.errorCode === 'USAGE_EXCEEDED') {
        log.error(
          `crawl ${watchId}: Context.dev credits are used up (402 USAGE_EXCEEDED). ` +
            `Pausing crawls for ${OUT_OF_CREDITS_PAUSE_MS / 60_000} minutes.`,
        );
        await deps.queue.rateLimit(OUT_OF_CREDITS_PAUSE_MS);
        throw Worker.RateLimitError();
      }

      if (err instanceof SnapshotTooLarge) {
        // The fetch happened, so its credits are spent even though nothing is stored.
        await deps.credits?.record(err.creditsUsed ?? 1);
      }
      const unrecoverable = err instanceof AuthError || err instanceof SnapshotTooLarge;
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (unrecoverable || lastAttempt) {
        await recordCrawlFailure(deps.db, watchId, err);
        log.error(`crawl ${watchId}: giving up: ${String(err)}`);
      } else {
        log.warn(
          `crawl ${watchId}: attempt ${job.attemptsMade + 1} failed, will retry: ${String(err)}`,
        );
      }
      if (unrecoverable)
        throw new UnrecoverableError(`${(err as Error).name}: ${(err as Error).message}`);
      throw err;
    } finally {
      await deps.hostLimiter?.release(host, holder);
    }
  };
}

export type CrawlWorkerOptions = {
  connection: Redis;
  /** Jobs this process runs at once. */
  concurrency: number;
  /** Requests per minute across all workers on this queue. */
  requestsPerMinute: number;
  prefix?: string;
  autorun?: boolean;
};

export function createCrawlWorker(deps: CrawlWorkerDeps, opts: CrawlWorkerOptions) {
  return new Worker<CrawlJobData, CrawlResult>(CRAWL_QUEUE, createCrawlProcessor(deps), {
    connection: opts.connection,
    prefix: opts.prefix,
    concurrency: opts.concurrency,
    // BullMQ's limiter is stored in Redis, so it is shared by every worker process.
    limiter: { max: opts.requestsPerMinute, duration: 60_000 },
    autorun: opts.autorun ?? true,
  });
}
