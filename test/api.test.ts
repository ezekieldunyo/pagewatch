import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { snapshots } from '../src/db/schema.js';
import { createRedis } from '../src/redis.js';
import { TEST_REDIS_URL } from './env.js';
import { createTestDb, testSecrets } from './helpers.js';

const testDb = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
// Fake DNS so the SSRF guard never touches the network: *.example.com is public.
const urlSafety = {
  resolve: async (host: string) => {
    if (host === 'example.com' || host.endsWith('.example.com')) {
      return [{ address: '93.184.215.14', family: 4 }];
    }
    throw new Error(`getaddrinfo ENOTFOUND ${host}`);
  },
};
const app = buildApp({ db: testDb.db, secrets: testSecrets, redis, urlSafety });

beforeAll(async () => {
  await app.ready();
});
beforeEach(async () => {
  await testDb.reset();
});
afterAll(async () => {
  await app.close();
  await testDb.close();
  redis.disconnect();
});

async function createWatch(body: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/watches', payload: body });
}

describe('POST /watches', () => {
  it('creates a watch with defaults', async () => {
    const res = await createWatch({ url: 'https://example.com/docs' });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      url: 'https://example.com/docs',
      label: null,
      intervalMinutes: 60,
      active: true,
      lastCheckedAt: null,
      lastStatus: null,
      latestSnapshotAt: null,
    });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('accepts label and intervalMinutes', async () => {
    const res = await createWatch({ url: 'http://example.com', label: 'Ex', intervalMinutes: 15 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ label: 'Ex', intervalMinutes: 15 });
  });

  it.each([
    ['non-http scheme', { url: 'ftp://example.com/file' }],
    ['javascript: url', { url: 'javascript:alert(1)' }],
    ['not a url', { url: 'hello' }],
    ['missing url', {}],
    ['interval too small', { url: 'https://example.com', intervalMinutes: 1 }],
    ['interval under the 15-minute floor', { url: 'https://example.com', intervalMinutes: 14 }],
    ['interval not an integer', { url: 'https://example.com', intervalMinutes: 7.5 }],
  ])('rejects %s with 400', async (_name, body) => {
    const res = await createWatch(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('validation_error');
  });

  it.each([
    ['cloud metadata', 'http://169.254.169.254/latest/meta-data', 'private_address'],
    ['localhost', 'http://localhost/admin', 'blocked_hostname'],
    ['decimal loopback', 'http://2130706433/', 'private_address'],
    ['credentials', 'https://user:pw@example.com/', 'credentials'],
    ['odd port', 'https://example.com:6379/', 'bad_port'],
    ['unresolvable host', 'https://nope.invalid/', 'dns_failure'],
  ])('rejects an unsafe URL (%s) with 400', async (_name, url, reason) => {
    const res = await createWatch({ url });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'unsafe_url', reason });
    const list = await app.inject({ method: 'GET', url: '/watches' });
    expect(list.json().watches).toHaveLength(0);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/watches',
      headers: { 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /watches', () => {
  it('lists watches, newest first', async () => {
    await createWatch({ url: 'https://a.example.com' });
    await createWatch({ url: 'https://b.example.com' });
    const res = await app.inject({ method: 'GET', url: '/watches' });
    expect(res.statusCode).toBe(200);
    expect(res.json().watches.map((w: { url: string }) => w.url)).toEqual([
      'https://b.example.com/',
      'https://a.example.com/',
    ]);
  });
});

describe('GET /watches/:id', () => {
  it('returns the watch with its latest snapshot time', async () => {
    const { id } = (await createWatch({ url: 'https://example.com' })).json();
    const older = new Date('2026-01-01T00:00:00Z');
    const newer = new Date('2026-01-02T00:00:00Z');
    await testDb.db.insert(snapshots).values(
      [older, newer].map((fetchedAt) => ({
        watchId: id,
        fetchedAt,
        contentMarkdown: '# hi',
        contentHash: 'h',
        latencyMs: 1,
      })),
    );

    const res = await app.inject({ method: 'GET', url: `/watches/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, latestSnapshotAt: newer.toISOString() });
  });

  it('returns 404 for an unknown id', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/watches/00000000-0000-4000-8000-000000000000',
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns 400 for a malformed id', async () => {
    const res = await app.inject({ method: 'GET', url: '/watches/not-a-uuid' });
    expect(res.statusCode).toBe(400);
  });
});

describe('DELETE /watches/:id', () => {
  it('deletes the watch and its snapshots', async () => {
    const { id } = (await createWatch({ url: 'https://example.com' })).json();
    await testDb.db
      .insert(snapshots)
      .values({ watchId: id, contentMarkdown: 'x', contentHash: 'h', latencyMs: 1 });

    const res = await app.inject({ method: 'DELETE', url: `/watches/${id}` });
    expect(res.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/watches/${id}` })).statusCode).toBe(404);
    expect(await testDb.db.select().from(snapshots)).toHaveLength(0);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/watches/00000000-0000-4000-8000-000000000000',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /health', () => {
  it('reports ok when Postgres and Redis are reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('reports 503 when Redis is unreachable', async () => {
    const deadRedis = new Redis('redis://127.0.0.1:1', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    deadRedis.on('error', () => {});
    const sick = buildApp({ db: testDb.db, secrets: testSecrets, redis: deadRedis });
    try {
      const res = await sick.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks).toEqual({ database: 'ok', redis: 'error' });
    } finally {
      await sick.close();
      deadRedis.disconnect();
    }
  });
});
