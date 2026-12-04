import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { PageFetcher } from '../src/contextdev/client.js';
import type { StoredDiff } from '../src/crawl/changes.js';
import { crawlWatch } from '../src/crawl/snapshot.js';
import { changes, snapshots, watchNoise, watches } from '../src/db/schema.js';
import { createTestDb } from './helpers.js';

const { db, reset, close } = createTestDb();
beforeEach(async () => {
  await reset();
});
afterAll(async () => {
  await close();
});

/** Serves the given pages in order, one per fetch. */
function sequence(pages: string[]): PageFetcher {
  let i = 0;
  return {
    fetchPage: async () => {
      const markdown = pages[Math.min(i++, pages.length - 1)]!;
      return { markdown, raw: { fake: true }, latencyMs: 1, creditsUsed: 1 };
    },
  };
}

async function insertWatch() {
  const [w] = await db.insert(watches).values({ url: 'https://example.com/pricing' }).returning();
  return w!;
}

const page = (opts: { price?: string; updated?: string; deal?: string } = {}) =>
  [
    '# Pricing',
    '',
    `Last updated: ${opts.updated ?? 'March 3, 2026'}`,
    '',
    '## Starter',
    '',
    `${opts.price ?? '$29'}/month, billed monthly.`,
    '',
    '## Deal of the day',
    '',
    `Today only: ${opts.deal ?? 'free socks with every plan'}.`,
  ].join('\n');

async function crawlAll(watchId: string, pages: string[]) {
  const fetcher = sequence(pages);
  const outcomes = [];
  for (let i = 0; i < pages.length; i++) outcomes.push(await crawlWatch(db, fetcher, watchId));
  return outcomes;
}

describe('change detection in crawlWatch', () => {
  it('stores no change for the first snapshot (baseline)', async () => {
    const w = await insertWatch();
    const [first] = await crawlAll(w.id, [page()]);
    expect(first!.change).toBeNull();
  });

  it('stores no change when only a timestamp changed', async () => {
    const w = await insertWatch();
    const [, second] = await crawlAll(w.id, [page(), page({ updated: 'March 9, 2026' })]);
    expect(second!.change).toBeNull();
    expect(await db.select().from(changes)).toHaveLength(0);
    expect(await db.select().from(snapshots)).toHaveLength(2);
  });

  it('stores a change when the price changed', async () => {
    const w = await insertWatch();
    const [first, second] = await crawlAll(w.id, [page(), page({ price: '$35' })]);
    const change = second!.change!;
    expect(change).toMatchObject({
      watchId: w.id,
      fromSnapshotId: first!.snapshot.id,
      toSnapshotId: second!.snapshot.id,
      summary: '1 section changed: Starter',
    });
    const diff = change.diff as StoredDiff;
    expect(diff.blocks).toMatchObject([
      {
        kind: 'modified',
        section: 'Starter',
        before: '$29/month, billed monthly.',
        after: '$35/month, billed monthly.',
      },
    ]);
    expect(diff.suppressed).toEqual([]);
    expect(await db.select().from(changes).where(eq(changes.watchId, w.id))).toHaveLength(1);
  });

  it('suppresses a block that changes on almost every crawl, but still alerts on real changes', async () => {
    const w = await insertWatch();
    const deals = ['socks', 'hats', 'mugs', 'pens', 'caps', 'bags'];
    const pages = deals.map((deal) => page({ deal }));
    // On the last crawl the price changes too.
    pages.push(page({ deal: 'scarves', price: '$35' }));

    const outcomes = await crawlAll(w.id, pages);
    const summaries = outcomes.map((o) => o.change?.summary ?? null);

    // Crawl 1 is the baseline. Crawls 2-4 alert on the deal (not yet known noisy).
    expect(summaries.slice(0, 4)).toEqual([
      null,
      '1 section changed: Deal of the day',
      '1 section changed: Deal of the day',
      '1 section changed: Deal of the day',
    ]);
    // By crawl 5 the deal block changed in 4 of the last 5 comparisons: suppressed.
    expect(summaries[4]).toBeNull();
    expect(summaries[5]).toBeNull();
    // The price change still comes through, with the deal kept as "suppressed".
    const last = outcomes[6]!.change!;
    expect(last.summary).toBe('1 section changed: Starter');
    const diff = last.diff as StoredDiff;
    expect(diff.blocks.map((b) => b.section)).toEqual(['Starter']);
    expect(diff.suppressed.map((b) => b.section)).toEqual(['Deal of the day']);

    const noise = await db.select().from(watchNoise).where(eq(watchNoise.watchId, w.id));
    expect(noise.map((n) => n.blockKey)).toContain('Deal of the day|paragraph|0');
  });

  it('lets a block become quiet again', async () => {
    const w = await insertWatch();
    const pages = ['a', 'b', 'c', 'd', 'e'].map((deal) => page({ deal }));
    // Then the deal stops rotating for 5 crawls.
    for (let i = 0; i < 5; i++) pages.push(page({ deal: 'e' }));
    pages.push(page({ deal: 'final' }));
    const outcomes = await crawlAll(w.id, pages);
    expect(outcomes.at(-1)!.change?.summary).toBe('1 section changed: Deal of the day');
    expect(await db.select().from(watchNoise).where(eq(watchNoise.watchId, w.id))).toHaveLength(1);
  });
});
