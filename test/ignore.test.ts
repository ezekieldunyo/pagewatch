import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import type { PageFetcher } from '../src/contextdev/client.js';
import { crawlWatch, IGNORE_SKIPPED_WARNING } from '../src/crawl/snapshot.js';
import { changes, watches } from '../src/db/schema.js';
import { RegexRunner } from '../src/diff/safe-regex.js';
import { createRedis } from '../src/redis.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

const { db, reset, close } = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
const app = buildApp({ db, ...testAppDeps(), redis });
const api = authed(app);
const runner = new RegexRunner(100);

beforeEach(async () => {
  await reset();
});
afterAll(async () => {
  await app.close();
  await runner.close();
  redis.disconnect();
  await close();
});

function sequence(pages: string[]): PageFetcher {
  let i = 0;
  return {
    fetchPage: async () => ({
      markdown: pages[Math.min(i++, pages.length - 1)]!,
      raw: null,
      latencyMs: 1,
      creditsUsed: 1,
    }),
  };
}

async function insertWatch(ignorePatterns: string[] = []) {
  const [w] = await db
    .insert(watches)
    .values({ url: 'https://example.com/', ignorePatterns })
    .returning();
  return w!;
}

async function crawlAll(watchId: string, pages: string[]) {
  const fetcher = sequence(pages);
  const out = [];
  for (let i = 0; i < pages.length; i++) out.push(await crawlWatch(db, fetcher, watchId, runner));
  return out;
}

const page = (visitors: number, body = 'Main text.') =>
  `# Home\n\n${body}\n\nVisitors today: ${visitors}`;

describe('per-watch ignore patterns', () => {
  it('ignores text matching a pattern', async () => {
    const plain = await insertWatch();
    const [, a] = await crawlAll(plain.id, [page(10), page(11)]);
    expect(a!.change?.summary).toBe('1 section changed: Home');

    const ignoring = await insertWatch(['^visitors today: \\d+$']);
    const [, b] = await crawlAll(ignoring.id, [page(10), page(11)]);
    expect(b!.change).toBeNull();
  });

  it('still sees real changes with patterns set', async () => {
    const w = await insertWatch(['^visitors today: \\d+$']);
    const [, second] = await crawlAll(w.id, [page(10), page(11, 'New main text.')]);
    expect(second!.change?.summary).toBe('1 section changed: Home');
  });

  it('a catastrophic pattern like (a+)+$ cannot hang the crawl', async () => {
    const w = await insertWatch(['(a+)+$']);
    const evil = `# Home\n\n${'a'.repeat(40)}!`;
    const started = Date.now();
    const [first, second] = await crawlAll(w.id, [evil, `${evil}\n\nNew paragraph.`]);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(first!.snapshot.id).toBeDefined();
    // Patterns were skipped, so the comparison ran without them and still works.
    expect(second!.change?.summary).toBe('1 section changed: Home');
    const [row] = await db.select().from(watches).where(eq(watches.id, w.id));
    expect(row).toMatchObject({ lastStatus: 'ok', lastError: IGNORE_SKIPPED_WARNING });
  });
});

describe('PATCH /watches/:id', () => {
  const patch = (id: string, payload: unknown) =>
    api({ method: 'PATCH', url: `/api/watches/${id}`, payload: payload as object });

  it('updates ignore patterns, label, interval and active', async () => {
    const w = await insertWatch();
    const res = await patch(w.id, {
      ignorePatterns: ['Visitors today: \\d+'],
      label: 'Home',
      intervalMinutes: 30,
      active: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ignorePatterns: ['Visitors today: \\d+'],
      label: 'Home',
      intervalMinutes: 30,
      active: false,
    });
  });

  it.each([
    ['a pattern over 200 chars', { ignorePatterns: ['a'.repeat(201)] }],
    ['an invalid regex', { ignorePatterns: ['(oops'] }],
    ['a pattern matching empty text', { ignorePatterns: ['.*'] }],
    ['more than 20 patterns', { ignorePatterns: Array.from({ length: 21 }, (_, i) => `p${i}`) }],
    ['an unknown field', { url: 'https://evil.example.com' }],
    ['an empty body', {}],
    ['interval under 15', { intervalMinutes: 5 }],
  ])('rejects %s with 400', async (_name, body) => {
    const w = await insertWatch();
    const res = await patch(w.id, body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('validation_error');
  });

  it('returns 404 for an unknown watch', async () => {
    const res = await patch('00000000-0000-4000-8000-000000000000', { active: false });
    expect(res.statusCode).toBe(404);
  });

  it('exposes ignorePatterns on GET', async () => {
    const w = await insertWatch(['x\\d+']);
    const res = await api({ method: 'GET', url: `/api/watches/${w.id}` });
    expect(res.json().ignorePatterns).toEqual(['x\\d+']);
    expect(await db.select().from(changes)).toHaveLength(0);
  });
});
