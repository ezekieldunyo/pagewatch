import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDeliveryWorker,
  isFinal,
  MAX_ATTEMPTS,
  processDelivery,
  retryDelay,
  RETRY_DELAYS_MS,
  type DeliveryDeps,
} from '../src/alerts/deliver.js';
import { sealDestination } from '../src/alerts/destination-secrets.js';
import { assertSafeDestination } from '../src/alerts/destinations.js';
import { createDeliverQueue, enqueueDeliveries } from '../src/alerts/outbox.js';
import { verify } from '../src/alerts/signing.js';
import { WebhookChannel } from '../src/alerts/webhook.js';
import { changes, deliveries, destinations, snapshots, watches } from '../src/db/schema.js';
import { createBullConnection } from '../src/queue.js';
import { SecretBox } from '../src/security/secret-box.js';
import { UnsafeUrlError, type UrlSafetyOptions } from '../src/security/url-safety.js';
import { TEST_REDIS_URL } from './env.js';
import { createTestDb, testSecrets } from './helpers.js';

const PREFIX = 'pagewatch-test';
const SECRET = 'whsec_test_secret';
const { db, reset, close } = createTestDb();
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

// --- a local webhook receiver -------------------------------------------------

type Received = { headers: IncomingHttpHeaders; body: string };
let server: Server;
let port: number;
let received: Received[] = [];
/** Status (or 'hang') to answer with, per request; the last one repeats. */
let script: (number | 'hang')[] = [200];
let responseBody = 'ok';
let delayMs = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      const next = script.length > 1 ? script.shift()! : script[0]!;
      if (next === 'hang') return; // never answer
      setTimeout(() => {
        if (next >= 300 && next < 400) res.setHeader('location', 'https://elsewhere.example/');
        res.writeHead(next).end(responseBody);
      }, delayMs);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await close();
});
beforeEach(async () => {
  await reset();
  received = [];
  script = [200];
  responseBody = 'ok';
  delayMs = 0;
});

/** Lets exactly the local receiver through the SSRF guard. */
const localOnly: UrlSafetyOptions = {
  allowedPorts: [80, 443, 0],
  isAllowedAddress: (a) => a === '127.0.0.1',
};

function deps(overrides: Partial<DeliveryDeps> = {}, urlSafety = localOnly): DeliveryDeps {
  return {
    db,
    secrets: testSecrets,
    publicUrl: 'https://pagewatch.example.com',
    channels: {
      webhook: new WebhookChannel({
        urlSafety: { ...urlSafety, allowedPorts: [...(urlSafety.allowedPorts ?? [80, 443]), port] },
        timeoutMs: 1_000,
      }),
    },
    log: quiet,
    ...overrides,
  };
}

async function seed(url?: string, active = true) {
  const [w] = await db
    .insert(watches)
    .values({ url: 'https://example.com/pricing', label: 'Pricing' })
    .returning();
  const snaps = await db
    .insert(snapshots)
    .values([
      { watchId: w!.id, contentMarkdown: 'a', contentHash: 'a', latencyMs: 1 },
      { watchId: w!.id, contentMarkdown: 'b', contentHash: 'b', latencyMs: 1 },
    ])
    .returning();
  const [c] = await db
    .insert(changes)
    .values({
      watchId: w!.id,
      fromSnapshotId: snaps[0]!.id,
      toSnapshotId: snaps[1]!.id,
      summary: '1 section changed: Starter',
    })
    .returning();
  const id = randomUUID();
  const config = { url: url ?? `http://127.0.0.1:${port}/hook` };
  const [d] = await db
    .insert(destinations)
    .values({
      id,
      type: 'webhook',
      active,
      ...sealDestination(testSecrets, { id, type: 'webhook', config, secret: SECRET }),
    })
    .returning();
  const [row] = await db
    .insert(deliveries)
    .values({ changeId: c!.id, destinationId: d!.id })
    .returning();
  return { watch: w!, change: c!, destination: d!, delivery: row! };
}

const deliveryRow = async (id: string) =>
  (await db.select().from(deliveries).where(eq(deliveries.id, id)))[0]!;

// --- tests ---------------------------------------------------------------------

describe('retry policy', () => {
  it('tries 8 times over about a day', () => {
    expect(MAX_ATTEMPTS).toBe(8);
    const total = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) / 3_600_000;
    expect(total).toBeGreaterThan(20);
    expect(total).toBeLessThan(26);
  });

  it('adds up to ±20% jitter', () => {
    expect(retryDelay(1, [1000], () => 0)).toBe(800);
    expect(retryDelay(1, [1000], () => 1)).toBe(1200);
    expect(retryDelay(9, [1000, 2000], () => 0.5)).toBe(2000);
  });

  it('gives up on a 4xx after one retry, on unsafe URLs at once', () => {
    const client = { ok: false, error: 'HTTP 404', retry: 'once' } as const;
    expect(isFinal(client, 1, 8)).toBe(false);
    expect(isFinal(client, 2, 8)).toBe(true);
    expect(isFinal({ ok: false, error: 'x', retry: 'no' }, 1, 8)).toBe(true);
    expect(isFinal({ ok: false, error: 'x', retry: 'yes' }, 7, 8)).toBe(false);
    expect(isFinal({ ok: false, error: 'x', retry: 'yes' }, 8, 8)).toBe(true);
  });
});

describe('processDelivery', () => {
  it('sends one signed webhook and marks the delivery delivered', async () => {
    const { delivery, watch, change } = await seed();
    const outcome = await processDelivery(deps(), delivery.id);
    expect(outcome).toEqual({ status: 'delivered', attempts: 1 });

    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    expect(headers['content-type']).toBe('application/json');
    expect(headers['pagewatch-delivery-id']).toBe(delivery.id);
    expect(headers['pagewatch-event']).toBe('page.changed');
    expect(
      verify({
        secret: SECRET,
        body,
        timestamp: headers['pagewatch-timestamp'] as string,
        signature: headers['pagewatch-signature'] as string,
      }),
    ).toEqual({ ok: true });
    expect(JSON.parse(body)).toEqual({
      event: 'page.changed',
      id: delivery.id,
      watch: { id: watch.id, url: 'https://example.com/pricing', label: 'Pricing' },
      change: {
        id: change.id,
        summary: '1 section changed: Starter',
        detectedAt: change.detectedAt.toISOString(),
        diffUrl: `https://pagewatch.example.com/changes/${change.id}`,
      },
    });

    expect(await deliveryRow(delivery.id)).toMatchObject({
      status: 'delivered',
      attempts: 1,
      responseStatus: 200,
      lastError: null,
    });
  });

  it('sends once when the same delivery is processed twice', async () => {
    const { delivery } = await seed();
    await processDelivery(deps(), delivery.id);
    expect(await processDelivery(deps(), delivery.id)).toEqual({
      status: 'skipped',
      reason: 'not_pending',
    });
    expect(received).toHaveLength(1);
  });

  it('sends once when two workers race for the same delivery', async () => {
    const { delivery } = await seed();
    delayMs = 200;
    const outcomes = await Promise.all([
      processDelivery(deps(), delivery.id),
      processDelivery(deps(), delivery.id),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['delivered', 'skipped']);
    expect(received).toHaveLength(1);
  });

  it('keeps the delivery pending if the process dies mid-send, then sends it again', async () => {
    const { delivery } = await seed();
    script = ['hang', 200];
    const first = processDelivery(deps(), delivery.id);
    // Wait for the request to reach the receiver, then kill the database
    // session holding the row lock, as if the worker process had died.
    while (received.length === 0) await new Promise((r) => setTimeout(r, 10));
    await db.execute(sql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and state = 'idle in transaction'
        -- (query text is truncated at 1 kB, so match its start)
        and query like 'select "deliveries"."id"%'`);
    await expect(first).rejects.toThrow();

    expect(await deliveryRow(delivery.id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await processDelivery(deps(), delivery.id)).toMatchObject({ status: 'delivered' });
    // The receiver saw it twice, with the same delivery ID to deduplicate on.
    expect(received.map((r) => r.headers['pagewatch-delivery-id'])).toEqual([
      delivery.id,
      delivery.id,
    ]);
  });

  it('schedules a retry on 5xx, 429, network errors and timeouts', async () => {
    const d = deps({ random: () => 0.5 });
    for (const status of [500, 503, 429] as const) {
      await reset();
      script = [status];
      const { delivery } = await seed();
      const before = Date.now();
      const outcome = await processDelivery(d, delivery.id);
      expect(outcome).toMatchObject({ status: 'retry', attempts: 1 });
      const next = (outcome as { nextAttemptAt: Date }).nextAttemptAt.getTime();
      expect(next - before).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[0]! - 1000);
      expect(await deliveryRow(delivery.id)).toMatchObject({
        status: 'pending',
        attempts: 1,
        responseStatus: status,
        lastError: `HTTP ${status}`,
      });
    }

    await reset();
    const refused = await seed('http://127.0.0.1:1/hook');
    const r1 = await processDelivery(
      deps({}, { ...localOnly, allowedPorts: [1] }),
      refused.delivery.id,
    );
    expect(r1).toMatchObject({ status: 'retry' });

    await reset();
    script = ['hang'];
    const slow = await seed();
    expect(await processDelivery(deps(), slow.delivery.id)).toMatchObject({ status: 'retry' });
    expect((await deliveryRow(slow.delivery.id)).lastError).toBe('Timed out');
  });

  it('gives up on other 4xx after one retry', async () => {
    script = [404];
    const { delivery } = await seed();
    const d = deps({ retryDelaysMs: [0, 0, 0] });
    expect(await processDelivery(d, delivery.id)).toMatchObject({ status: 'retry' });
    expect(await processDelivery(d, delivery.id)).toMatchObject({
      status: 'failed',
      attempts: 2,
      error: 'HTTP 404',
    });
    expect(received).toHaveLength(2);
  });

  it('does not follow redirects', async () => {
    script = [302];
    const { delivery } = await seed();
    const d = deps({ retryDelaysMs: [0] });
    await processDelivery(d, delivery.id);
    expect(await processDelivery(d, delivery.id)).toMatchObject({ status: 'failed' });
    expect(received).toHaveLength(2); // the redirect target was never requested
  });

  it('marks the delivery failed after the last attempt', async () => {
    script = [503];
    const { delivery } = await seed();
    const d = deps({ retryDelaysMs: [0, 0] }); // 3 attempts
    expect((await processDelivery(d, delivery.id)).status).toBe('retry');
    expect((await processDelivery(d, delivery.id)).status).toBe('retry');
    expect(await processDelivery(d, delivery.id)).toMatchObject({ status: 'failed', attempts: 3 });
    expect(await processDelivery(d, delivery.id)).toMatchObject({ status: 'skipped' });
    expect(received).toHaveLength(3);
    expect(await deliveryRow(delivery.id)).toMatchObject({ status: 'failed', attempts: 3 });
  });

  it('waits for the scheduled retry time if a job runs early', async () => {
    script = [500];
    const { delivery } = await seed();
    const first = await processDelivery(deps(), delivery.id);
    expect(first.status).toBe('retry');
    expect(await processDelivery(deps(), delivery.id)).toMatchObject({
      status: 'skipped',
      reason: 'not_due',
    });
    expect(received).toHaveLength(1);
  });

  it('never stores or returns the response body, and truncates errors', async () => {
    script = [500];
    responseBody = `internal details ${'x'.repeat(2000)}`;
    const { delivery } = await seed();
    await processDelivery(deps(), delivery.id);
    const row = await deliveryRow(delivery.id);
    expect(row.lastError).toBe('HTTP 500');
    expect(JSON.stringify(row)).not.toContain('internal details');
  });

  it('fails a disabled destination without sending', async () => {
    const { delivery } = await seed(undefined, false);
    expect(await processDelivery(deps(), delivery.id)).toMatchObject({
      status: 'failed',
      error: 'Destination is disabled',
    });
    expect(received).toHaveLength(0);
  });
});

describe('SSRF', () => {
  const host = 'hooks.receiver.example';
  const url = `https://${host}/hook`;

  it('rejects a webhook pointing at a private address when it is created', async () => {
    for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1']) {
      const resolve = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
      await expect(
        assertSafeDestination({ type: 'webhook', config: { url } }, { resolve }),
      ).rejects.toBeInstanceOf(UnsafeUrlError);
    }
    await expect(
      assertSafeDestination({ type: 'webhook', config: { url: 'http://127.0.0.1/x' } }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('refuses to send when DNS changed to a private address after creation', async () => {
    let address = '93.184.215.14'; // public: passes at create time
    const resolve = async () => [{ address, family: 4 }];
    await assertSafeDestination({ type: 'webhook', config: { url } }, { resolve });

    const { delivery } = await seed(url);
    address = '127.0.0.1'; // DNS rebinding: now points at us
    const outcome = await processDelivery(deps({}, { resolve }), delivery.id);
    expect(outcome).toMatchObject({ status: 'failed' });
    expect((await deliveryRow(delivery.id)).lastError).toMatch(/Unsafe URL.*non-public/);
    expect(received).toHaveLength(0);
  });
});

describe('delivery worker (BullMQ)', () => {
  const connection = createBullConnection(TEST_REDIS_URL);
  const queue = createDeliverQueue(connection, PREFIX);

  afterEach(async () => {
    await queue.obliterate({ force: true });
  });
  afterAll(async () => {
    await queue.close();
    connection.disconnect();
  });

  it('retries a receiver that fails twice, then delivers exactly once', async () => {
    await queue.obliterate({ force: true });
    script = [500, 503, 200];
    const { delivery } = await seed();
    const worker = createDeliveryWorker(deps({ retryDelaysMs: [50, 50, 50] }), {
      connection: createBullConnection(TEST_REDIS_URL),
      prefix: PREFIX,
    });
    try {
      await enqueueDeliveries(queue, [delivery.id]);
      const deadline = Date.now() + 10_000;
      while ((await deliveryRow(delivery.id)).status === 'pending' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(await deliveryRow(delivery.id)).toMatchObject({
        status: 'delivered',
        attempts: 3,
        responseStatus: 200,
      });
      // Re-queuing a delivered delivery sends nothing more.
      await enqueueDeliveries(queue, [delivery.id]);
      await new Promise((r) => setTimeout(r, 300));
      expect(received).toHaveLength(3);
      expect(new Set(received.map((r) => r.headers['pagewatch-delivery-id']))).toEqual(
        new Set([delivery.id]),
      );
    } finally {
      await worker.close();
    }
  });
});

describe('encrypted destination credentials', () => {
  it('retries (does not give up) when the worker has the wrong key', async () => {
    const { delivery } = await seed();
    const wrongKey = SecretBox.fromBase64(Buffer.alloc(32, 9).toString('base64'));
    const outcome = await processDelivery(deps({ secrets: wrongKey }), delivery.id);
    expect(outcome).toMatchObject({ status: 'retry', attempts: 1 });
    expect(received).toHaveLength(0);
    expect((await deliveryRow(delivery.id)).lastError).toMatch(/Could not decrypt destination/);
  });
});
