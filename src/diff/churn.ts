/**
 * Repeated-churn suppression. Some blocks change on nearly every crawl (a
 * "deal of the day", a visitor counter, a rotating testimonial) in ways no
 * regex anticipates. We track, per watch and per block position, whether it
 * changed in each of the last WINDOW comparisons. A block that changed in at
 * least THRESHOLD of them is "noisy": still stored, never alerted on.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { watchNoise } from '../db/schema.js';

export const CHURN_WINDOW = 5;
export const CHURN_THRESHOLD = 4;
const MASK = (1 << CHURN_WINDOW) - 1;

export function popcount(n: number): number {
  let count = 0;
  for (let v = n; v; v &= v - 1) count++;
  return count;
}

/** Shift in one comparison result; bit 0 is the latest. */
export function nextHistory(prev: number, changed: boolean): number {
  return ((prev << 1) | (changed ? 1 : 0)) & MASK;
}

export function isNoisy(history: number): boolean {
  return popcount(history) >= CHURN_THRESHOLD;
}

/**
 * Record one comparison for a watch: `changedKeys` are the block positions
 * that changed this time (empty when nothing changed). Every tracked position
 * is shifted, so "changed 4 of the last 5 times" counts unchanged crawls too.
 * Returns the positions that are noisy after this comparison.
 */
export async function recordComparison(
  db: DbOrTx,
  watchId: string,
  changedKeys: Iterable<string>,
): Promise<Set<string>> {
  const changed = new Set(changedKeys);
  const rows = await db.select().from(watchNoise).where(eq(watchNoise.watchId, watchId));

  const next = new Map<string, number>();
  for (const row of rows)
    next.set(row.blockKey, nextHistory(row.history, changed.has(row.blockKey)));
  for (const key of changed) if (!next.has(key)) next.set(key, 1);

  const keep = [...next].filter(([, h]) => h !== 0);
  const drop = [...next].filter(([, h]) => h === 0).map(([k]) => k);

  if (drop.length) {
    await db
      .delete(watchNoise)
      .where(and(eq(watchNoise.watchId, watchId), inArray(watchNoise.blockKey, drop)));
  }
  if (keep.length) {
    const now = new Date();
    await db
      .insert(watchNoise)
      .values(keep.map(([blockKey, history]) => ({ watchId, blockKey, history, updatedAt: now })))
      .onConflictDoUpdate({
        target: [watchNoise.watchId, watchNoise.blockKey],
        set: { history: sql.raw('excluded."history"'), updatedAt: now },
      });
  }
  return new Set(keep.filter(([, h]) => isNoisy(h)).map(([k]) => k));
}
