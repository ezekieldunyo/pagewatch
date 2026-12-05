/** Alert destinations and deliveries. */
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Channels } from '../alerts/deliver.js';
import { openDestination, sealDestination } from '../alerts/destination-secrets.js';
import { assertSafeDestination, DestinationInput } from '../alerts/destinations.js';
import type { SendResult } from '../alerts/message.js';
import { enqueueDeliveries, type DeliverJobData } from '../alerts/outbox.js';
import { generateSecret } from '../alerts/signing.js';
import type { Db } from '../db/client.js';
import {
  deliveries,
  destinations,
  watches,
  type Delivery,
  type Destination,
} from '../db/schema.js';
import { SecretBoxError, type SecretBox } from '../security/secret-box.js';
import { UnsafeUrlError, type UrlSafetyOptions } from '../security/url-safety.js';
import type { DeliveryDto, DestinationDto } from '../shared/api.js';
import { parseOrThrow } from './validation.js';

export type AlertRouteDeps = {
  db: Db;
  /** Encrypts webhook secrets and Slack URLs at rest. */
  secrets: SecretBox;
  /** URL-safety options for destination URLs (see destinationUrlSafety). */
  urlSafety?: UrlSafetyOptions;
  /** Used by POST /destinations/:id/test. */
  channels?: Partial<Channels>;
  /** Used by POST /deliveries/:id/retry. Without it, the sweeper picks the retry up. */
  deliverQueue?: Queue<DeliverJobData>;
};

const CreateDestinationBody = z.intersection(
  DestinationInput,
  z.object({
    watchId: z.uuid().nullable().optional(),
    active: z.boolean().optional(),
  }),
);
const IdParams = z.object({ id: z.uuid() });
const ListDestinationsQuery = z.object({ watchId: z.uuid().optional() }).strict();
const ListDeliveriesQuery = z
  .object({
    status: z.enum(['pending', 'delivered', 'failed']).optional(),
    destinationId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

/**
 * A Slack incoming-webhook URL is itself a credential (anyone with it can
 * post), so it is encrypted at rest and never returned. The host and first
 * path segment are always `https://hooks.slack.com/services`, so the API shows
 * that fixed prefix without decrypting anything.
 */
function publicConfig(d: Destination): DestinationDto['config'] {
  if (d.type !== 'slack') return d.config as DestinationDto['config'];
  return { url: 'https://hooks.slack.com/services/…' };
}

/** `d` may be sealed or opened: the DTO never includes the secret or the Slack URL. */
function destinationDto(d: Destination): DestinationDto {
  return {
    id: d.id,
    watchId: d.watchId,
    type: d.type,
    config: publicConfig(d),
    active: d.active,
    signed: d.secret !== null,
    createdAt: d.createdAt.toISOString(),
  };
}

function deliveryDto(d: Delivery): DeliveryDto {
  return {
    id: d.id,
    changeId: d.changeId,
    destinationId: d.destinationId,
    status: d.status,
    attempts: d.attempts,
    lastError: d.lastError,
    responseStatus: d.responseStatus,
    lastAttemptAt: d.lastAttemptAt?.toISOString() ?? null,
    nextAttemptAt: d.nextAttemptAt?.toISOString() ?? null,
    deliveredAt: d.deliveredAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

const notFound = (what: string) => ({ error: 'not_found', message: `${what} not found` });

export function registerAlertRoutes(app: FastifyInstance, deps: AlertRouteDeps): void {
  const { db } = deps;

  app.post('/destinations', async (req, reply) => {
    const body = parseOrThrow(CreateDestinationBody, req.body);
    if (body.watchId) {
      const [w] = await db
        .select({ id: watches.id })
        .from(watches)
        .where(eq(watches.id, body.watchId));
      if (!w) return reply.code(404).send(notFound('Watch'));
    }
    try {
      await assertSafeDestination(body, deps.urlSafety);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return reply
          .code(400)
          .send({ error: 'unsafe_url', reason: err.reason, message: err.message });
      }
      throw err;
    }
    const secret = body.type === 'webhook' ? generateSecret() : null;
    // The id is chosen here because it's bound into the ciphertext.
    const id = randomUUID();
    const sealed = sealDestination(deps.secrets, {
      id,
      type: body.type,
      config: body.config,
      secret,
    });
    const [created] = await db
      .insert(destinations)
      .values({
        id,
        type: body.type,
        watchId: body.watchId ?? null,
        active: body.active ?? true,
        ...sealed,
      })
      .returning();
    // The only time the secret is ever returned.
    return reply.code(201).send({ ...destinationDto(created!), ...(secret ? { secret } : {}) });
  });

  app.get('/destinations', async (req) => {
    const query = parseOrThrow(ListDestinationsQuery, req.query);
    const rows = await db
      .select()
      .from(destinations)
      .where(query.watchId ? eq(destinations.watchId, query.watchId) : undefined)
      .orderBy(desc(destinations.createdAt));
    return { destinations: rows.map(destinationDto) };
  });

  app.delete('/destinations/:id', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const deleted = await db
      .delete(destinations)
      .where(eq(destinations.id, id))
      .returning({ id: destinations.id });
    if (deleted.length === 0) return reply.code(404).send(notFound('Destination'));
    return reply.code(204).send();
  });

  // Our server makes an outbound request on demand here, so cap how often.
  const testRateLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  app.post('/destinations/:id/test', testRateLimit, async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const [dest] = await db.select().from(destinations).where(eq(destinations.id, id));
    if (!dest) return reply.code(404).send(notFound('Destination'));
    const channel = deps.channels?.[dest.type];
    if (!channel) {
      return reply
        .code(501)
        .send({ error: 'not_configured', message: `${dest.type} alerts are not configured` });
    }
    const messageId = randomUUID();
    let result: SendResult;
    try {
      result = await channel.send(openDestination(deps.secrets, dest), {
        event: 'test',
        id: messageId,
        watch: null,
        change: null,
      });
    } catch (err) {
      req.log.warn({ err }, 'test alert failed');
      result = {
        ok: false,
        error:
          err instanceof SecretBoxError
            ? 'Could not decrypt destination credentials (check SECRETS_ENCRYPTION_KEY)'
            : 'Destination config is invalid',
        retry: 'no',
      };
    }
    return {
      id: messageId,
      delivered: result.ok,
      responseStatus: result.status ?? null,
      error: result.ok ? null : result.error,
    };
  });

  app.get('/deliveries', async (req) => {
    const query = parseOrThrow(ListDeliveriesQuery, req.query);
    const rows = await db
      .select()
      .from(deliveries)
      .where(
        and(
          query.status ? eq(deliveries.status, query.status) : undefined,
          query.destinationId ? eq(deliveries.destinationId, query.destinationId) : undefined,
        ),
      )
      .orderBy(desc(deliveries.createdAt), desc(deliveries.id))
      .limit(query.limit);
    return { deliveries: rows.map(deliveryDto) };
  });

  app.post('/deliveries/:id/retry', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    // Only failed deliveries: a pending one is already being retried, and a
    // delivered one must not be sent twice.
    const [updated] = await db
      .update(deliveries)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: null, lastError: null })
      .where(and(eq(deliveries.id, id), eq(deliveries.status, 'failed')))
      .returning();
    if (!updated) {
      const [exists] = await db.select().from(deliveries).where(eq(deliveries.id, id));
      if (!exists) return reply.code(404).send(notFound('Delivery'));
      return reply.code(409).send({
        error: 'conflict',
        message: `Only failed deliveries can be retried (this one is ${exists.status})`,
      });
    }
    if (deps.deliverQueue) await enqueueDeliveries(deps.deliverQueue, [updated.id]);
    return reply.code(202).send(deliveryDto(updated));
  });
}
