import type { Queue } from 'bullmq';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { watches } from './db/schema.js';
import { enqueueCrawls, type CrawlJobData } from './queue.js';

/** Arbitrary constant key for the scheduler's Postgres advisory lock. */
export const SCHEDULER_LOCK_KEY = 7_405_220_001;
/** Upper bound per tick, so one tick can't flood the queue. */
const MAX_PER_TICK = 500;

export type SchedulerDeps = {
  db: Db;
  queue: Queue<CrawlJobData>;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
};

export type TickResult = { status: 'ok'; due: number; enqueued: number } | { status: 'locked' };

/**
 * One scheduler pass: find due watches and queue a crawl for each.
 *
 * A watch is due when it is active and both
 * - it was never checked, or `last_checked_at + interval <= now`, and
 * - it was never queued, or `last_enqueued_at + interval <= now`.
 * The second rule stops a watch whose job is still waiting or retrying from
 * being queued again every minute.
 *
 * Runs inside a transaction holding a Postgres advisory lock, so two scheduler
 * instances never run a tick at the same time. The job ID (watch + minute) is a
 * second guard against double-enqueue.
 */
export async function schedulerTick(deps: SchedulerDeps, now = new Date()): Promise<TickResult> {
  return deps.db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(${SCHEDULER_LOCK_KEY}) as locked`,
    );
    if (!lock?.locked) return { status: 'locked' as const };

    const intervalElapsed = (col: typeof watches.lastCheckedAt | typeof watches.lastEnqueuedAt) =>
      or(
        isNull(col),
        sql`${col} + ${watches.intervalMinutes} * interval '1 minute' <= ${now.toISOString()}::timestamptz`,
      );

    const due = await tx
      .select({ id: watches.id })
      .from(watches)
      .where(
        and(
          eq(watches.active, true),
          intervalElapsed(watches.lastCheckedAt),
          intervalElapsed(watches.lastEnqueuedAt),
        ),
      )
      // Longest-waiting first, so a budget cut-off is fair.
      .orderBy(asc(sql`coalesce(${watches.lastEnqueuedAt}, 'epoch'::timestamptz)`))
      .limit(MAX_PER_TICK);

    const ids = due.map((w) => w.id);
    if (ids.length === 0) return { status: 'ok' as const, due: 0, enqueued: 0 };

    await tx.update(watches).set({ lastEnqueuedAt: now }).where(inArray(watches.id, ids));
    // Queue inside the transaction: if this throws, the timestamps roll back
    // and the next tick tries again. If the commit fails after this, the job
    // IDs stop the retry from double-queuing the same minute.
    const enqueued = await enqueueCrawls(deps.queue, ids, now);
    return { status: 'ok' as const, due: ids.length, enqueued };
  });
}

/** Run `schedulerTick` now and then every `intervalMs`. Returns a stop function. */
export function startScheduler(deps: SchedulerDeps, intervalMs = 60_000): () => Promise<void> {
  const log = deps.log ?? console;
  let running: Promise<unknown> = Promise.resolve();

  const tick = () => {
    running = schedulerTick(deps)
      .then((r) => {
        if (r.status === 'ok' && r.enqueued > 0)
          log.info(`scheduler: queued ${r.enqueued} crawl(s)`);
      })
      .catch((err: unknown) => log.error('scheduler: tick failed:', err));
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
