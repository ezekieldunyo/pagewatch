/**
 * Delivery processor: sends one outbox row to its destination.
 *
 * The `deliveries` row is the source of truth. Each attempt runs in a
 * transaction that locks the row (`FOR UPDATE SKIP LOCKED`), sends, and
 * records the result before committing:
 * - A row that is already delivered or failed is skipped, so processing the
 *   same job twice sends once.
 * - Two workers can't send the same row at once: the second one skips it.
 * - If the process dies mid-send, the transaction rolls back and the row is
 *   still pending, so it is sent again later. The receiver may then see the
 *   same Pagewatch-Delivery-Id twice, which is why it's there.
 *
 * Retries are scheduled from the row's attempt count (8 attempts over about
 * a day, with jitter), not from BullMQ's, so a re-queued job can't reset them.
 */
import { DelayedError, Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Db } from '../db/client.js';
import { changes, deliveries, destinations, watches, type Destination } from '../db/schema.js';
import { SecretBoxError, type SecretBox } from '../security/secret-box.js';
import { openDestination } from './destination-secrets.js';
import type { AlertMessage, Channel, SendResult } from './message.js';
import { truncateError } from './message.js';
import { DELIVER_QUEUE, type DeliverJobData } from './outbox.js';

/** Wait before attempts 2..8: 1m, 5m, 30m, 1h, 3h, 6h, 12h (about 22.6 hours in all). */
export const RETRY_DELAYS_MS = [1, 5, 30, 60, 180, 360, 720].map((m) => m * 60_000);
/** Total attempts, first one included. */
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** Each delay is scaled by a random factor in [1 - JITTER, 1 + JITTER]. */
export const JITTER = 0.2;
/** Attempts for a "probably permanent" failure (a 4xx other than 408/429). */
const CLIENT_ERROR_ATTEMPTS = 2;

export type Channels = Record<Destination['type'], Channel>;

export type DeliveryDeps = {
  db: Db;
  /** Decrypts webhook secrets and Slack URLs. */
  secrets: SecretBox;
  channels: Partial<Channels>;
  /** Base URL of this Pagewatch instance, for links to the diff. */
  publicUrl: string;
  retryDelaysMs?: readonly number[];
  random?: () => number;
  now?: () => Date;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
};

export type DeliveryOutcome =
  | { status: 'delivered'; attempts: number }
  | { status: 'retry'; attempts: number; nextAttemptAt: Date }
  | { status: 'failed'; attempts: number; error: string }
  | {
      status: 'skipped';
      reason: 'not_pending' | 'locked' | 'not_due' | 'not_found';
      nextAttemptAt?: Date;
    };

export function retryDelay(
  attempt: number,
  delays: readonly number[] = RETRY_DELAYS_MS,
  random: () => number = Math.random,
): number {
  const base = delays[Math.min(attempt - 1, delays.length - 1)]!;
  return Math.round(base * (1 - JITTER + 2 * JITTER * random()));
}

/** Should attempt number `attempt` (1-based) that ended in `result` be the last one? */
export function isFinal(result: SendResult, attempt: number, maxAttempts: number): boolean {
  if (result.ok) return true;
  if (attempt >= maxAttempts) return true;
  if (result.retry === 'no') return true;
  if (result.retry === 'once') return attempt >= CLIENT_ERROR_ATTEMPTS;
  return false;
}

export function diffUrl(publicUrl: string, changeId: string): string {
  return new URL(`/changes/${changeId}`, publicUrl).href;
}

/** Process one delivery. Safe to call any number of times, concurrently. */
export async function processDelivery(
  deps: DeliveryDeps,
  deliveryId: string,
): Promise<DeliveryOutcome> {
  const now = deps.now ?? (() => new Date());
  const delays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  const maxAttempts = delays.length + 1;

  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        delivery: deliveries,
        destination: destinations,
        change: changes,
        watch: watches,
      })
      .from(deliveries)
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .innerJoin(changes, eq(changes.id, deliveries.changeId))
      .innerJoin(watches, eq(watches.id, changes.watchId))
      .where(eq(deliveries.id, deliveryId))
      .for('update', { of: deliveries, skipLocked: true });

    if (!row) {
      // Either gone (cascade delete) or another worker holds the lock.
      const [exists] = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(eq(deliveries.id, deliveryId));
      return { status: 'skipped', reason: exists ? 'locked' : 'not_found' };
    }
    const { delivery, destination, change, watch } = row;
    if (delivery.status !== 'pending') return { status: 'skipped', reason: 'not_pending' };
    // A job that ran early (e.g. a stalled job restarted right away) waits for its slot.
    if (delivery.nextAttemptAt && delivery.nextAttemptAt.getTime() > now().getTime() + 1000) {
      return { status: 'skipped', reason: 'not_due', nextAttemptAt: delivery.nextAttemptAt };
    }

    const attempt = delivery.attempts + 1;
    let result: SendResult;
    const channel = deps.channels[destination.type];
    if (!destination.active) {
      result = { ok: false, error: 'Destination is disabled', retry: 'no' };
    } else if (!channel) {
      result = { ok: false, error: `No ${destination.type} channel configured`, retry: 'no' };
    } else {
      const message: AlertMessage = {
        event: 'page.changed',
        id: delivery.id,
        watch: { id: watch.id, url: watch.url, label: watch.label },
        change: {
          id: change.id,
          summary: change.summary,
          detectedAt: change.detectedAt.toISOString(),
          diffUrl: diffUrl(deps.publicUrl, change.id),
        },
      };
      try {
        result = await channel.send(openDestination(deps.secrets, destination), message);
      } catch (err) {
        if (err instanceof SecretBoxError) {
          // Most likely a wrong SECRETS_ENCRYPTION_KEY on this worker: a deploy
          // problem that can be fixed, so keep retrying rather than give up.
          result = {
            ok: false,
            error: `Could not decrypt destination: ${err.message}`,
            retry: 'yes',
          };
        } else {
          // A channel bug or bad stored config: don't retry forever.
          result = { ok: false, error: truncateError(String(err)), retry: 'no' };
        }
      }
    }

    const at = now();
    const base = {
      attempts: attempt,
      lastAttemptAt: at,
      responseStatus: result.status ?? null,
    };
    if (result.ok) {
      await tx
        .update(deliveries)
        .set({
          ...base,
          status: 'delivered',
          deliveredAt: at,
          lastError: null,
          nextAttemptAt: null,
        })
        .where(eq(deliveries.id, delivery.id));
      return { status: 'delivered', attempts: attempt };
    }
    if (isFinal(result, attempt, maxAttempts)) {
      await tx
        .update(deliveries)
        .set({ ...base, status: 'failed', lastError: result.error, nextAttemptAt: null })
        .where(eq(deliveries.id, delivery.id));
      return { status: 'failed', attempts: attempt, error: result.error };
    }
    const nextAttemptAt = new Date(at.getTime() + retryDelay(attempt, delays, deps.random));
    await tx
      .update(deliveries)
      .set({ ...base, lastError: result.error, nextAttemptAt })
      .where(eq(deliveries.id, delivery.id));
    return { status: 'retry', attempts: attempt, nextAttemptAt };
  });
}

/** BullMQ handler: run the delivery, then park the job until the next retry if needed. */
export function createDeliveryProcessor(deps: DeliveryDeps) {
  const log = deps.log ?? console;
  return async (job: Job<DeliverJobData>, token?: string): Promise<DeliveryOutcome> => {
    const outcome = await processDelivery(deps, job.data.deliveryId);
    const id = job.data.deliveryId;
    switch (outcome.status) {
      case 'delivered':
        log.info(`deliver ${id}: delivered (attempt ${outcome.attempts})`);
        return outcome;
      case 'failed':
        log.warn(
          `deliver ${id}: failed for good after ${outcome.attempts} attempts: ${outcome.error}`,
        );
        return outcome;
      case 'retry':
      case 'skipped': {
        const at = outcome.nextAttemptAt;
        if (!at) return outcome; // nothing left to do (not pending, locked, gone)
        if (outcome.status === 'retry') {
          log.warn(
            `deliver ${id}: attempt ${outcome.attempts} failed, retrying at ${at.toISOString()}`,
          );
        }
        await job.moveToDelayed(at.getTime(), token);
        throw new DelayedError(`delivery ${id} retries at ${at.toISOString()}`);
      }
    }
  };
}

export type DeliveryWorkerOptions = {
  connection: Redis;
  concurrency?: number;
  prefix?: string;
  autorun?: boolean;
};

export function createDeliveryWorker(deps: DeliveryDeps, opts: DeliveryWorkerOptions) {
  return new Worker<DeliverJobData, DeliveryOutcome>(DELIVER_QUEUE, createDeliveryProcessor(deps), {
    connection: opts.connection,
    prefix: opts.prefix,
    concurrency: opts.concurrency ?? 5,
    autorun: opts.autorun ?? true,
  });
}
