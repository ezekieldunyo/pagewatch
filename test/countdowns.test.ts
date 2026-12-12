/**
 * Rules v3 end to end: countdowns are ignored per watch (on by default),
 * while changed dates and added or removed items always alert, even in a
 * block that churn suppression has marked as noisy.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import type { PageFetcher } from '../src/contextdev/client.js';
import type { StoredDiff } from '../src/crawl/changes.js';
import { crawlWatch } from '../src/crawl/snapshot.js';
import { watches } from '../src/db/schema.js';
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

async function insertWatch(maskCountdowns?: boolean) {
  const [w] = await db
    .insert(watches)
    .values({ url: 'https://hackathons.example/', maskCountdowns })
    .returning();
  return w!;
}

async function crawlAll(watchId: string, pages: string[]) {
  const fetcher = sequence(pages);
  const out = [];
  for (let i = 0; i < pages.length; i++) out.push(await crawlWatch(db, fetcher, watchId, runner));
  return out.map((o) => o.change);
}

const listing = (o: { left?: number; dates?: string; people?: number; extra?: string } = {}) =>
  [
    '# Hackathons',
    '',
    `Showing ${o.extra ? 3 : 2} hackathons`,
    '',
    '## Open',
    '',
    `- **Build with Web Data** · ${o.dates ?? 'Nov 11, 2026 - Jan 11, 2027'} · ${o.left ?? 30} days left · ${o.people ?? 1204} participants`,
    '- **Crawl Jam** · Dec 1 - Dec 20, 2026 · 88 participants',
    ...(o.extra ? [o.extra] : []),
  ].join('\n');

describe('countdowns and counts (rules v3)', () => {
  it('ignores a countdown ticking and participant counts by default', async () => {
    const w = await insertWatch();
    expect(w.maskCountdowns).toBe(true);
    const pages = [30, 29, 28, 27, 26, 25, 24].map((left, i) =>
      listing({ left, people: 1204 + i * 37 }),
    );
    expect(await crawlAll(w.id, pages)).toEqual(Array(7).fill(null));
  });

  it('alerts on every tick, even after many, when countdown masking is off', async () => {
    const w = await insertWatch(false);
    const pages = [30, 29, 28, 27, 26, 25, 24].map((left) => listing({ left }));
    const changes = await crawlAll(w.id, pages);
    expect(changes[0]).toBeNull();
    // Churn would call this block noisy after 4 of 5; the guard keeps the ticks.
    for (const c of changes.slice(1)) expect(c?.summary).toBe('1 section changed: Open');
  });

  it('alerts on a moved deadline in a block that changes on every check', async () => {
    const w = await insertWatch(false);
    const pages = [30, 29, 28, 27, 26].map((left) => listing({ left }));
    pages.push(listing({ left: 25, dates: 'Nov 11, 2026 - Jan 18, 2027' }));
    const last = (await crawlAll(w.id, pages)).at(-1)!;
    const diff = last!.diff as StoredDiff;
    expect(diff.blocks).toHaveLength(1);
    expect(diff.blocks[0]).toMatchObject({ kind: 'modified' });
    expect(JSON.stringify(diff.blocks[0])).toContain('Jan 18, 2027');
  });

  it('alerts on an added hackathon, and the listing count is not a change of its own', async () => {
    const w = await insertWatch();
    const extra = '- **New Jam** · Jan 5 - Jan 9, 2027 · 40 days left · 3 participants';
    const changes = await crawlAll(w.id, [listing(), listing({ left: 29, extra })]);
    const diff = changes[1]!.diff as StoredDiff;
    expect(diff.blocks).toMatchObject([
      { kind: 'added', text: expect.stringContaining('New Jam') },
    ]);
    expect(diff.suppressed).toEqual([]);
  });
});

describe('lines that come and go (rules v3)', () => {
  const blog = (...play: string[]) =>
    [
      '# Weblog',
      '',
      '## Friday, 4th December 2026',
      '',
      'Datasette in WebAssembly, a short post.',
      ...play.flatMap((l) => ['', l]),
      '',
      '## Elsewhere',
      '',
      'Links of the day.',
    ].join('\n');

  it('alerts until a line has come and gone, then hides its repeats; a new line still alerts', async () => {
    const w = await insertWatch();
    const play = 'Play: Datasette in WebAssembly';
    const changes = await crawlAll(w.id, [
      blog(),
      blog(play), // 1. added for the first time: alert
      blog(), // 2. removed, never removed before: alert
      blog(play), // 3. back again: has come and gone, but the position isn't noisy yet: alert
      blog(), // 4. noisy position (4 of 4) and a repeat: hidden
      blog(play), // 5. hidden
      blog(play, 'Play: A brand-new video'), // 6. a line never seen before, added: alert
    ]);
    expect(changes.map((c) => c !== null)).toEqual([false, true, true, true, false, false, true]);
    const last = changes.at(-1)!.diff as StoredDiff;
    expect(JSON.stringify(last.blocks)).toContain('A brand-new video');
  });
});

describe('maskCountdowns in the API', () => {
  it('is on for a new watch and can be turned off and on', async () => {
    const created = await api({
      method: 'POST',
      url: '/api/watches',
      payload: { url: 'https://example.com/' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().maskCountdowns).toBe(true);
    const id = created.json().id as string;

    const off = await api({
      method: 'PATCH',
      url: `/api/watches/${id}`,
      payload: { maskCountdowns: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().maskCountdowns).toBe(false);
    const get = await api({ method: 'GET', url: `/api/watches/${id}` });
    expect(get.json().maskCountdowns).toBe(false);
  });

  it('can be set when the watch is created', async () => {
    const res = await api({
      method: 'POST',
      url: '/api/watches',
      payload: { url: 'https://example.com/', maskCountdowns: false },
    });
    expect(res.json().maskCountdowns).toBe(false);
  });

  it('rejects a non-boolean', async () => {
    const w = await insertWatch();
    const res = await api({
      method: 'PATCH',
      url: `/api/watches/${w.id}`,
      payload: { maskCountdowns: 'no' },
    });
    expect(res.statusCode).toBe(400);
  });
});
