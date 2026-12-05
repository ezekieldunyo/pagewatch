import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channels } from '../src/alerts/deliver.js';
import type { Channel } from '../src/alerts/message.js';
import { createDeliverQueue, deliveryJobId } from '../src/alerts/outbox.js';
import { buildApp } from '../src/api/app.js';
import { changes, deliveries, destinations, snapshots, watches } from '../src/db/schema.js';
import { createBullConnection } from '../src/queue.js';
import { createRedis } from '../src/redis.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

const PREFIX = 'pagewatch-test';
const { db, reset, close } = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
const connection = createBullConnection(TEST_REDIS_URL);
const deliverQueue = createDeliverQueue(connection, PREFIX);

const webhookSend = vi.fn<Channel['send']>();
const channels: Partial<Channels> = { webhook: { send: webhookSend } };
const PUBLIC_IP = '93.184.215.14';
const resolve = vi.fn(async (_host: string) => [{ address: PUBLIC_IP, family: 4 }]);
const app = buildApp({
  db,
  ...testAppDeps(),
  redis,
  channels,
  deliverQueue,
  destinationUrlSafety: { resolve },
});
const api = authed(app);

beforeEach(async () => {
  await reset();
  await deliverQueue.obliterate({ force: true });
  webhookSend.mockReset();
  resolve.mockClear();
});
afterAll(async () => {
  await deliverQueue.obliterate({ force: true });
  await deliverQueue.close();
  connection.disconnect();
  await app.close();
  redis.disconnect();
  await close();
});

const post = (url: string, payload?: object) => api({ method: 'POST', url, payload });
const get = (url: string) => api({ method: 'GET', url });
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/SECRETTOKEN';

describe('POST /destinations', () => {
  it('creates a webhook and returns its secret once', async () => {
    const res = await post('/api/destinations', {
      type: 'webhook',
      config: { url: 'https://hooks.example.com/pagewatch' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      type: 'webhook',
      watchId: null,
      active: true,
      signed: true,
      config: { url: 'https://hooks.example.com/pagewatch' },
    });
    expect(body.secret).toMatch(/^whsec_/);
    expect(resolve).toHaveBeenCalledWith('hooks.example.com');

    const list = (await get('/api/destinations')).json();
    expect(list.destinations).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(body.secret);
    expect(list.destinations[0]).not.toHaveProperty('secret');
  });

  it('can scope a destination to one watch', async () => {
    const [w] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
    const res = await post('/api/destinations', {
      type: 'email',
      watchId: w!.id,
      config: { to: 'me@example.com' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ watchId: w!.id, signed: false });
    expect(res.json()).not.toHaveProperty('secret');
    expect((await get(`/api/destinations?watchId=${w!.id}`)).json().destinations).toHaveLength(1);
    expect((await get(`/api/destinations?watchId=${UNKNOWN}`)).json().destinations).toHaveLength(0);
  });

  it('rejects webhook URLs that point at private or internal addresses', async () => {
    for (const url of [
      'http://127.0.0.1/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost/hook',
      'https://hooks.example.com:8443/hook',
    ]) {
      const res = await post('/api/destinations', { type: 'webhook', config: { url } });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error).toBe('unsafe_url');
    }
    resolve.mockResolvedValueOnce([{ address: '10.1.2.3', family: 4 }]);
    const res = await post('/api/destinations', {
      type: 'webhook',
      config: { url: 'https://internal.example.com/hook' },
    });
    expect(res.json()).toMatchObject({ error: 'unsafe_url', reason: 'private_address' });
    expect(await db.select().from(destinations)).toHaveLength(0);
  });

  it('only accepts Slack URLs on https://hooks.slack.com, and hides them in lists', async () => {
    for (const url of ['https://evil.example/services/x', 'http://hooks.slack.com/services/x']) {
      const res = await post('/api/destinations', { type: 'slack', config: { url } });
      expect(res.statusCode, url).toBe(400);
    }
    const ok = await post('/api/destinations', { type: 'slack', config: { url: SLACK_URL } });
    expect(ok.statusCode).toBe(201);
    const list = (await get('/api/destinations')).json();
    expect(list.destinations[0].config).toEqual({ url: 'https://hooks.slack.com/services/…' });
    expect(JSON.stringify(list)).not.toContain('SECRETTOKEN');
  });

  it('validates the body', async () => {
    const bad = [
      { type: 'sms', config: { to: '+1555' } },
      { type: 'email', config: { to: 'not-an-email' } },
      { type: 'webhook', config: { url: 'ftp://x.example/' } },
      { type: 'webhook', config: { url: 'https://x.example/', extra: 1 } },
      { type: 'webhook' },
    ];
    for (const payload of bad) {
      expect((await post('/api/destinations', payload)).statusCode, JSON.stringify(payload)).toBe(
        400,
      );
    }
    const res = await post('/api/destinations', {
      type: 'email',
      watchId: UNKNOWN,
      config: { to: 'me@example.com' },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('DELETE /destinations/:id', () => {
  it('deletes, then 404s', async () => {
    const { id } = (
      await post('/api/destinations', { type: 'email', config: { to: 'me@example.com' } })
    ).json();
    expect((await api({ method: 'DELETE', url: `/api/destinations/${id}` })).statusCode).toBe(204);
    expect((await api({ method: 'DELETE', url: `/api/destinations/${id}` })).statusCode).toBe(404);
  });
});

describe('POST /destinations/:id/test', () => {
  async function webhook() {
    return (
      await post('/api/destinations', {
        type: 'webhook',
        config: { url: 'https://hooks.example.com/' },
      })
    ).json() as { id: string };
  }

  it('sends a test event and reports the result', async () => {
    const { id } = await webhook();
    webhookSend.mockResolvedValueOnce({ ok: true, status: 204 });
    const res = await post(`/api/destinations/${id}/test`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ delivered: true, responseStatus: 204, error: null });
    const [dest, message] = webhookSend.mock.calls[0]!;
    expect(dest.id).toBe(id);
    expect(message).toMatchObject({ event: 'test', watch: null, change: null });
  });

  it('reports a failed test send', async () => {
    const { id } = await webhook();
    webhookSend.mockResolvedValueOnce({ ok: false, status: 500, error: 'HTTP 500', retry: 'yes' });
    expect((await post(`/api/destinations/${id}/test`)).json()).toMatchObject({
      delivered: false,
      responseStatus: 500,
      error: 'HTTP 500',
    });
  });

  it('404s for an unknown destination, 501 for an unconfigured channel', async () => {
    expect((await post(`/api/destinations/${UNKNOWN}/test`)).statusCode).toBe(404);
    const { id } = (
      await post('/api/destinations', { type: 'email', config: { to: 'me@example.com' } })
    ).json();
    expect((await post(`/api/destinations/${id}/test`)).statusCode).toBe(501);
  });
});

describe('deliveries', () => {
  async function seedDeliveries() {
    const [w] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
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
        summary: 's',
      })
      .returning();
    const dests = await db
      .insert(destinations)
      .values(
        [1, 2, 3].map(() => ({ type: 'webhook' as const, config: { url: 'https://h.example/' } })),
      )
      .returning();
    const [failed, delivered, pending] = await db
      .insert(deliveries)
      .values([
        {
          changeId: c!.id,
          destinationId: dests[0]!.id,
          status: 'failed',
          attempts: 8,
          lastError: 'HTTP 500',
        },
        { changeId: c!.id, destinationId: dests[1]!.id, status: 'delivered', attempts: 1 },
        { changeId: c!.id, destinationId: dests[2]!.id, status: 'pending' },
      ])
      .returning();
    return { failed: failed!, delivered: delivered!, pending: pending! };
  }

  it('lists deliveries, filtered by status', async () => {
    const { failed } = await seedDeliveries();
    expect((await get('/api/deliveries')).json().deliveries).toHaveLength(3);
    const res = (await get('/api/deliveries?status=failed')).json();
    expect(res.deliveries).toEqual([
      expect.objectContaining({
        id: failed.id,
        status: 'failed',
        attempts: 8,
        lastError: 'HTTP 500',
      }),
    ]);
    expect((await get('/api/deliveries?status=nope')).statusCode).toBe(400);
  });

  it('retries a failed delivery: resets it and queues a job', async () => {
    const { failed } = await seedDeliveries();
    const res = await post(`/api/deliveries/${failed.id}/retry`);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    expect(await deliverQueue.getJob(deliveryJobId(failed.id))).toBeDefined();
  });

  it('refuses to retry a delivered or pending delivery, 404s an unknown one', async () => {
    const { delivered, pending } = await seedDeliveries();
    expect((await post(`/api/deliveries/${delivered.id}/retry`)).statusCode).toBe(409);
    expect((await post(`/api/deliveries/${pending.id}/retry`)).statusCode).toBe(409);
    expect((await post(`/api/deliveries/${UNKNOWN}/retry`)).statusCode).toBe(404);
  });
});
