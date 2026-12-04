/**
 * The alert outbox.
 *
 * Saving a change and recording "these destinations must hear about it"
 * happen in one database transaction (`createDeliveriesForChange`). Queue jobs
 * are only a nudge to send them: if the process dies before a job is queued,
 * or Redis loses it, the sweeper finds the pending row and queues it again.
 */
import { Queue, type JobsOptions } from 'bullmq';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { DbOrTx } from '../db/client.js';
import { deliveries, destinations, type Change } from '../db/schema.js';

export const DELIVER_QUEUE = 'deliver';

export type DeliverJobData = { deliveryId: string };

/** A pending delivery whose retry is this overdue is assumed lost and re-queued. */
export const STUCK_AFTER_MS = 5 * 60_000;

/**
 * Retries are scheduled by the delivery processor from `deliveries.attempts`
 * (the database is the source of truth), not by BullMQ, so one attempt here.
 */
export const DELIVER_JOB_OPTIONS: JobsOptions = {
  attempts: 1,
  removeOnComplete: { age: 24 * 3600, count: 5_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** One job ID per delivery: queuing the same delivery twice is a no-op. */
export function deliveryJobId(deliveryId: string): string {
  return `deliver-${deliveryId}`;
}

export function createDeliverQueue(connection: Redis, prefix?: string): Queue<DeliverJobData> {
  return new Queue<DeliverJobData>(DELIVER_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: DELIVER_JOB_OPTIONS,
  });
}

/**
 * Insert one pending delivery per active destination that matches the
 * change's watch (scoped to it, or global). Call inside the transaction that
 * inserts the change. Returns the new delivery IDs.
 */
export async function createDeliveriesForChange(
  db: DbOrTx,
  change: Pick<Change, 'id' | 'watchId'>,
): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    insert into ${deliveries} (change_id, destination_id)
    select ${change.id}, d.id from ${destinations} d
    where d.active and (d.watch_id is null or d.watch_id = ${change.watchId})
    on conflict (change_id, destination_id) do nothing
    returning id`);
  return rows.map((r) => r.id);
}

/**
 * Queue a delivery job for each ID. A job that is already waiting, delayed or
 * running is left alone (same job ID). A finished job with the same ID is
 * removed first, so a delivery that was reset to pending can run again.
 * Returns how many jobs were added.
 */
export async function enqueueDeliveries(
  queue: Queue<DeliverJobData>,
  deliveryIds: string[],
): Promise<number> {
  let added = 0;
  for (const deliveryId of deliveryIds) {
    const jobId = deliveryJobId(deliveryId);
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state !== 'completed' && state !== 'failed') continue;
      await existing.remove();
    }
    await queue.add('deliver', { deliveryId }, { ...DELIVER_JOB_OPTIONS, jobId });
    added++;
  }
  return added;
}

/** Queue jobs for every pending delivery of one change (right after the crawl commits). */
export async function enqueueDeliveriesForChange(
  db: DbOrTx,
  queue: Queue<DeliverJobData>,
  changeId: string,
): Promise<number> {
  const rows = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(and(eq(deliveries.changeId, changeId), eq(deliveries.status, 'pending')));
  return enqueueDeliveries(
    queue,
    rows.map((r) => r.id),
  );
}

/**
 * Re-queue pending deliveries that should have run more than STUCK_AFTER_MS
 * ago: never queued (crash between commit and enqueue), or whose delayed
 * retry job was lost. Deliveries whose job is still waiting are skipped by
 * `enqueueDeliveries`, so running this often is harmless.
 */
export async function sweepStuckDeliveries(
  db: DbOrTx,
  queue: Queue<DeliverJobData>,
  now: Date = new Date(),
  limit = 500,
): Promise<number> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();
  const rows = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.status, 'pending'),
        or(
          and(
            isNull(deliveries.nextAttemptAt),
            lt(deliveries.createdAt, sql`${cutoff}::timestamptz`),
          ),
          lt(deliveries.nextAttemptAt, sql`${cutoff}::timestamptz`),
        ),
      ),
    )
    .limit(limit);
  return enqueueDeliveries(
    queue,
    rows.map((r) => r.id),
  );
}

/** Run the sweeper every `intervalMs`. Returns a stop function. */
export function startSweeper(
  db: DbOrTx,
  queue: Queue<DeliverJobData>,
  opts: { intervalMs?: number; log?: Pick<Console, 'info' | 'error'> } = {},
): () => void {
  const log = opts.log ?? console;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const n = await sweepStuckDeliveries(db, queue);
      if (n > 0) log.info(`sweeper: re-queued ${n} stuck deliveries`);
    } catch (err) {
      log.error('sweeper failed:', err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 60_000);
  void tick();
  return () => clearInterval(timer);
}
