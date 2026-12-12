import { createDeliveriesForChange } from '../alerts/outbox.js';
import type { DbOrTx } from '../db/client.js';
import { changes, type Change, type Snapshot } from '../db/schema.js';
import {
  loadFlapped,
  recordComparison,
  recordLines,
  splitSuppressed,
  type ChurnGuard,
} from '../diff/churn.js';
import { diffNormalized, summarize, type BlockChange } from '../diff/detect.js';
import { normalize, type Normalized } from '../diff/normalize.js';

/** What we store in `changes.diff`. */
export type StoredDiff = {
  /** Meaningful changes: the ones alerts are about. */
  blocks: BlockChange[];
  /** Changes in blocks that churn on almost every crawl: kept, never alerted on. */
  suppressed: BlockChange[];
};

export type DetectOptions = {
  /**
   * Normalizes both snapshots for comparison (per-watch ignore rules plug in
   * here). Defaults to the standard pipeline without ignore patterns.
   */
  normalizePair?: (
    previousMarkdown: string,
    currentMarkdown: string,
  ) => Promise<{ previous: Normalized; current: Normalized }>;
  /**
   * What churn suppression may never hide (rules v3): changed dates and added
   * or removed items. Defaults to the current rules with countdowns masked;
   * `null` suppresses everything in a noisy position (rules v1/v2).
   */
  churnGuard?: ChurnGuard;
};

const defaultPair = async (previousMarkdown: string, currentMarkdown: string) => ({
  previous: normalize(previousMarkdown),
  current: normalize(currentMarkdown),
});

/**
 * Compare a new snapshot with the previous one and store a `changes` row if
 * the page changed in a way worth alerting on. Returns that row, or null.
 *
 * 1. Same normalized hash: no change (fast path, no diffing).
 * 2. Otherwise diff the blocks.
 * 3. Update the watch's churn history; drop changes in noisy blocks, except
 *    the ones the churn guard protects (dates, added or removed items that
 *    haven't come and gone before).
 * 4. Store a row only if meaningful changes remain, plus one pending
 *    delivery per matching destination (the alert outbox).
 */
export async function detectAndStoreChange(
  db: DbOrTx,
  previous: Snapshot | null,
  current: Snapshot,
  opts: DetectOptions = {},
): Promise<Change | null> {
  if (!previous) return null; // first snapshot is the baseline

  if (previous.contentHash === current.contentHash) {
    await recordComparison(db, current.watchId, []);
    return null;
  }

  const pair = await (opts.normalizePair ?? defaultPair)(
    previous.contentMarkdown,
    current.contentMarkdown,
  );
  const diff = diffNormalized(pair.previous, pair.current);
  const noisy = await recordComparison(
    db,
    current.watchId,
    diff.blocks.map((b) => b.key),
  );
  const base = opts.churnGuard === undefined ? { countdownsMasked: true } : opts.churnGuard;
  // v3: lines this watch has seen come and go before (history read before this comparison is recorded).
  const guard = base && { ...base, flapped: await loadFlapped(db, current.watchId, diff.blocks) };
  if (guard) await recordLines(db, current.watchId, diff.blocks);
  const { meaningful, suppressed } = splitSuppressed(diff.blocks, noisy, guard);
  if (meaningful.length === 0) return null;

  const stored: StoredDiff = { blocks: meaningful, suppressed };
  const [row] = await db
    .insert(changes)
    .values({
      watchId: current.watchId,
      fromSnapshotId: previous.id,
      toSnapshotId: current.id,
      summary: summarize(meaningful),
      diff: stored,
    })
    .returning();
  // Outbox: same transaction as the change, so an alert can't be lost between
  // saving the change and queuing the delivery.
  await createDeliveriesForChange(db, row!);
  return row!;
}
