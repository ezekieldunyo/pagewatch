/**
 * Repeated-churn suppression. Some blocks change on nearly every crawl (a
 * "deal of the day", a visitor counter, a rotating testimonial) in ways no
 * regex anticipates. We track, per watch and per block position, whether it
 * changed in each of the last WINDOW comparisons. A block that changed in at
 * least THRESHOLD of them is "noisy": still stored, never alerted on.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { watchLineHistory, watchNoise } from '../db/schema.js';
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
  /**
   * Block texts this watch has already seen both added and removed in earlier
   * comparisons (see loadFlapped): their repeats may be hidden.
   */
  flapped?: ReadonlySet<string>;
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
 *     position), like a rotating "deal of the day", with the same dates, and
 *   - an added or removed block (list items too) whose exact text has come
 *     and gone before: added in one earlier comparison and removed in
 *     another, like an embed title that extractions sometimes leave out.
 * Any other added or removed list item or table row, any other pure addition
 * or removal, and any change to a date always alert.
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
    if (guard.flapped?.has(c.text)) return true;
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

/** Line history older than this is forgotten: an item that left long ago and returns is news. */
export const LINE_HISTORY_DAYS = 30;

const textHash = (text: string) => createHash('sha256').update(text).digest('hex');

type AddedOrRemoved = Extract<BlockChange, { kind: 'added' | 'removed' }>;
const addedOrRemoved = (blocks: BlockChange[]): AddedOrRemoved[] =>
  blocks.filter((b): b is AddedOrRemoved => b.kind !== 'modified');

/**
 * The texts among this comparison's added and removed blocks that the watch
 * has seen both added and removed before. Read before `recordLines`, so the
 * current comparison never counts as its own history.
 */
export async function loadFlapped(
  db: DbOrTx,
  watchId: string,
  blocks: BlockChange[],
): Promise<Set<string>> {
  const byHash = new Map(addedOrRemoved(blocks).map((b) => [textHash(b.text), b.text]));
  if (byHash.size === 0) return new Set();
  const rows = await db
    .select({ textHash: watchLineHistory.textHash })
    .from(watchLineHistory)
    .where(
      and(
        eq(watchLineHistory.watchId, watchId),
        inArray(watchLineHistory.textHash, [...byHash.keys()]),
        eq(watchLineHistory.added, true),
        eq(watchLineHistory.removed, true),
      ),
    );
  return new Set(rows.map((r) => byHash.get(r.textHash)!));
}

/** Remember which texts this comparison added and removed, and forget stale ones. */
export async function recordLines(
  db: DbOrTx,
  watchId: string,
  blocks: BlockChange[],
  now = new Date(),
): Promise<void> {
  const seen = new Map<string, { added: boolean; removed: boolean }>();
  for (const b of addedOrRemoved(blocks)) {
    const h = textHash(b.text);
    const s = seen.get(h) ?? { added: false, removed: false };
    s[b.kind] = true;
    seen.set(h, s);
  }
  if (seen.size) {
    await db
      .insert(watchLineHistory)
      .values([...seen].map(([h, s]) => ({ watchId, textHash: h, ...s, updatedAt: now })))
      .onConflictDoUpdate({
        target: [watchLineHistory.watchId, watchLineHistory.textHash],
        set: {
          added: sql`${watchLineHistory.added} or excluded."added"`,
          removed: sql`${watchLineHistory.removed} or excluded."removed"`,
          updatedAt: now,
        },
      });
  }
  const cutoff = new Date(now.getTime() - LINE_HISTORY_DAYS * 24 * 60 * 60 * 1000);
  await db
    .delete(watchLineHistory)
    .where(and(eq(watchLineHistory.watchId, watchId), lt(watchLineHistory.updatedAt, cutoff)));
}
