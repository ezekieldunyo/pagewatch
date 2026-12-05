import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import type { PageFetcher } from '../src/contextdev/client.js';
import { crawlWatch } from '../src/crawl/snapshot.js';
import { snapshots, watches } from '../src/db/schema.js';
import { createRedis } from '../src/redis.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

const { db, reset, close } = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
const app = buildApp({ db, ...testAppDeps(), redis });
const api = authed(app);

beforeEach(async () => {
  await reset();
});
afterAll(async () => {
  await app.close();
  redis.disconnect();
  await close();
});

const get = (url: string) => api({ method: 'GET', url });
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

async function insertWatch() {
  const [w] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
  return w!;
}

/** Crawl the watch once per page, so each consecutive pair is a real change. */
async function crawlPages(watchId: string, pages: string[]) {
  let i = 0;
  const fetcher: PageFetcher = {
    fetchPage: async () => ({
      markdown: pages[i++]!,
      raw: { big: 'x' },
      latencyMs: 5,
      creditsUsed: 1,
    }),
  };
  for (let n = 0; n < pages.length; n++) await crawlWatch(db, fetcher, watchId);
}

/** Follow nextCursor until the end, collecting ids. */
async function collect(path: string, key: 'changes' | 'snapshots', limit: number) {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res = await get(`${path}?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    ids.push(...body[key].map((r: { id: string }) => r.id));
    cursor = body.nextCursor;
    pages++;
  } while (cursor && pages < 20);
  return { ids, pages };
}

describe('GET /watches/:id/changes', () => {
  it('lists changes newest first, with summaries and no diff', async () => {
    const w = await insertWatch();
    await crawlPages(w.id, ['# A\n\none', '# A\n\ntwo', '# A\n\nthree']);
    const res = await get(`/api/watches/${w.id}/changes`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.changes).toHaveLength(2);
    expect(body.changes[0]).toMatchObject({ summary: '1 section changed: A' });
    expect(body.changes[0]).not.toHaveProperty('diff');
    expect(Date.parse(body.changes[0].detectedAt)).toBeGreaterThanOrEqual(
      Date.parse(body.changes[1].detectedAt),
    );
    expect(body.nextCursor).toBeNull();
  });

  it('pages through every change exactly once', async () => {
    const w = await insertWatch();
    // Each crawl adds a new paragraph (a new block position), so churn
    // suppression never kicks in and every crawl is a real change.
    const versions = Array.from({ length: 8 }, (_, i) =>
      ['# A', ...Array.from({ length: i + 1 }, (_, k) => `paragraph number ${k}`)].join('\n\n'),
    );
    await crawlPages(w.id, versions);
    const { ids, pages } = await collect(`/api/watches/${w.id}/changes`, 'changes', 3);
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
    expect(pages).toBe(3);
  });

  it('returns 404 for an unknown watch and 400 for a bad cursor or limit', async () => {
    expect((await get(`/api/watches/${UNKNOWN}/changes`)).statusCode).toBe(404);
    const w = await insertWatch();
    expect((await get(`/api/watches/${w.id}/changes?cursor=garbage`)).statusCode).toBe(400);
    expect((await get(`/api/watches/${w.id}/changes?limit=0`)).statusCode).toBe(400);
    expect((await get(`/api/watches/${w.id}/changes?limit=101`)).statusCode).toBe(400);
  });
});

describe('GET /changes/:id', () => {
  it('returns the full diff', async () => {
    const w = await insertWatch();
    await crawlPages(w.id, ['# Pricing\n\n$29/month', '# Pricing\n\n$35/month']);
    const list = (await get(`/api/watches/${w.id}/changes`)).json();
    const res = await get(`/api/changes/${list.changes[0].id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      watchId: w.id,
      summary: '1 section changed: Pricing',
      diff: {
        blocks: [{ kind: 'modified', before: '$29/month', after: '$35/month' }],
        suppressed: [],
      },
    });
  });

  it('returns 404 for an unknown change', async () => {
    expect((await get(`/api/changes/${UNKNOWN}`)).statusCode).toBe(404);
  });
});

describe('GET /watches/:id/snapshots', () => {
  it('lists snapshots without the raw API response', async () => {
    const w = await insertWatch();
    await crawlPages(w.id, ['# A\n\none', '# A\n\ntwo']);
    const body = (await get(`/api/watches/${w.id}/snapshots`)).json();
    expect(body.snapshots).toHaveLength(2);
    expect(body.snapshots[0]).toMatchObject({
      contentMarkdown: '# A\n\ntwo',
      latencyMs: 5,
      creditsUsed: 1,
    });
    expect(body.snapshots[0]).not.toHaveProperty('rawResponse');
  });

  it('pages correctly when rows share a timestamp or differ by microseconds', async () => {
    const w = await insertWatch();
    const values = Array.from({ length: 6 }, (_, i) => ({
      watchId: w.id,
      contentMarkdown: `v${i}`,
      contentHash: `h${i}`,
      latencyMs: 1,
    }));
    await db.insert(snapshots).values(values);
    // Three rows at the exact same instant, three spread over microseconds of one millisecond.
    await db.execute(sql`
      update snapshots set fetched_at = case
        when content_markdown in ('v0', 'v1', 'v2') then '2026-12-04 10:00:00.123000+00'::timestamptz
        when content_markdown = 'v3' then '2026-12-04 10:00:00.123100+00'::timestamptz
        when content_markdown = 'v4' then '2026-12-04 10:00:00.123400+00'::timestamptz
        else '2026-12-04 10:00:00.123900+00'::timestamptz end
      where watch_id = ${w.id}`);
    const { ids } = await collect(`/api/watches/${w.id}/snapshots`, 'snapshots', 2);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('returns 404 for an unknown watch', async () => {
    expect((await get(`/api/watches/${UNKNOWN}/snapshots`)).statusCode).toBe(404);
  });
});
