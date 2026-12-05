import type { Queue } from 'bullmq';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { CreditLedger } from './credits.js';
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
  /** Daily credit budget. Without one, the scheduler queues every due watch. */
  credits?: CreditLedger;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
};

export type TickResult =
  | {
      status: 'ok';
      due: number;
      enqueued: number;
      /** Due watches left for later because the daily credit budget is spent. */
      heldForBudget: number;
    }
  | { status: 'locked' };

/** Jobs that will still spend credits: queued, running, or waiting to retry. */
async function pendingJobs(queue: Queue<CrawlJobData>): Promise<number> {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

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
 *
 * Credit budget: each queued job is assumed to cost 1 credit (a scrape). The
 * tick queues at most `remaining budget - jobs already pending` watches; the
 * rest stay due and go out once the budget resets at midnight UTC.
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
          // Demo watches point at fictional pages: never crawl them, even if active.
          eq(watches.isDemo, false),
          intervalElapsed(watches.lastCheckedAt),
          intervalElapsed(watches.lastEnqueuedAt),
        ),
      )
      // Longest-waiting first, so a budget cut-off is fair.
      .orderBy(asc(sql`coalesce(${watches.lastEnqueuedAt}, 'epoch'::timestamptz)`))
      .limit(MAX_PER_TICK);

    if (due.length === 0) return { status: 'ok' as const, due: 0, enqueued: 0, heldForBudget: 0 };

    let allowance = due.length;
    if (deps.credits) {
      const budget = await deps.credits.status();
      const pending = await pendingJobs(deps.queue);
      allowance = Math.max(0, Math.min(due.length, budget.remaining - pending));
      if (allowance < due.length) {
        (deps.log ?? console).warn(
          `scheduler: daily credit budget reached (${budget.used}/${budget.budget} credits used ` +
            `on ${budget.date} UTC, ${pending} job(s) pending). Queued ${allowance}, holding ` +
            `${due.length - allowance} due watch(es) until midnight UTC. ` +
            'Raise DAILY_CREDIT_BUDGET to crawl more.',
        );
      }
    }
    const ids = due.slice(0, allowance).map((w) => w.id);
    const heldForBudget = due.length - ids.length;
    if (ids.length === 0)
      return { status: 'ok' as const, due: due.length, enqueued: 0, heldForBudget };

    await tx.update(watches).set({ lastEnqueuedAt: now }).where(inArray(watches.id, ids));
    // Queue inside the transaction: if this throws, the timestamps roll back
    // and the next tick tries again. If the commit fails after this, the job
    // IDs stop the retry from double-queuing the same minute.
    const enqueued = await enqueueCrawls(deps.queue, ids, now);
    return { status: 'ok' as const, due: due.length, enqueued, heldForBudget };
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
