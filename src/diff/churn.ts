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
import { blockKindOfKey, type BlockChange } from './detect.js';
import { protectedTokens } from './normalize.js';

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

/**
 * Rules v3: what churn suppression may never hide. `null` means no guard
 * (rules v1/v2, so the benchmark replays them exactly as they ran).
 */
export type ChurnGuard = {
  /** The watch masks countdowns; when it doesn't, a countdown tick must alert. */
  countdownsMasked: boolean;
} | null;

/** Block kinds that are items of a list: adding or swapping one is never noise. */
const ITEM_KINDS = new Set(['list-item', 'table-row']);

const sameTokens = (a: string, b: string, countdowns: boolean) =>
  protectedTokens(a, { countdowns }).join('\n') === protectedTokens(b, { countdowns }).join('\n');

/**
 * Split a comparison's changes into the ones to alert on and the ones in
 * noisy positions. With a guard, a noisy position only hides:
 *   - a modified block whose dates (and kept countdowns) are unchanged, and
 *   - a paragraph or heading replaced in place (removed and added at the same
 *     position), like a rotating "deal of the day", with the same dates.
 * Added or removed list items and table rows, pure additions and removals,
 * and any change to a date always alert.
 */
export function splitSuppressed(
  blocks: BlockChange[],
  noisy: Set<string>,
  guard: ChurnGuard,
): { meaningful: BlockChange[]; suppressed: BlockChange[] } {
  const hide = (c: BlockChange): boolean => {
    if (!noisy.has(c.key)) return false;
    if (!guard) return true;
    const countdowns = guard.countdownsMasked;
    if (c.kind === 'modified') return sameTokens(c.before, c.after, countdowns);
    if (ITEM_KINDS.has(blockKindOfKey(c.key))) return false;
    const other = blocks.find(
      (o) => o.key === c.key && o.kind === (c.kind === 'added' ? 'removed' : 'added'),
    );
    if (!other || other.kind === 'modified') return false;
    return sameTokens(c.text, other.text, countdowns);
  };
  const meaningful: BlockChange[] = [];
  const suppressed: BlockChange[] = [];
  for (const c of blocks) (hide(c) ? suppressed : meaningful).push(c);
  return { meaningful, suppressed };
}
