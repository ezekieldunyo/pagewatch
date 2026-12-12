import { createHash } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { PageFetcher } from '../contextdev/client.js';
import type { Db } from '../db/client.js';
import { snapshots, watches, type Change, type Snapshot, type Watch } from '../db/schema.js';
import type { FetchResult } from '../contextdev/types.js';
import { CURRENT_RULES, normalize, type RulesVersion } from '../diff/normalize.js';
import { sharedRegexRunner, type RegexRunner } from '../diff/safe-regex.js';
import { normalizeForWatch, normalizePairForWatch } from '../diff/watch-normalize.js';
import { detectAndStoreChange } from './changes.js';

export class WatchNotFound extends Error {
  constructor(readonly watchId: string) {
    super(`Watch ${watchId} not found`);
  }
}

/** Thrown for watches created by `pnpm seed:demo`: they must never be fetched. */
export class DemoWatchNotCrawlable extends Error {
  constructor(readonly watchId: string) {
    super(`Watch ${watchId} is demo data and is never crawled`);
    this.name = 'DemoWatchNotCrawlable';
  }
}

/**
 * Largest page we store, as Markdown (UTF-8 bytes). Real pages are far
 * smaller (tens of KB); this stops one huge or hostile page from filling
 * Postgres and making the snapshots API return many megabytes per request.
 * The full provider response (which embeds the Markdown) may be twice this.
 */
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;

/**
 * The fetched page is over MAX_SNAPSHOT_BYTES. Not retried: the page won't
 * shrink in a minute, and every retry costs credits. Truncating instead would
 * hide changes past the cut and invent changes where the cut moves.
 */
export class SnapshotTooLarge extends Error {
  constructor(
    readonly bytes: number,
    readonly limit: number,
    /** Credits the fetch cost, as reported by the API: they're spent anyway. */
    readonly creditsUsed: number | null,
  ) {
    super(
      `Page is ${(bytes / 1024 / 1024).toFixed(1)} MiB, over the ${limit / 1024 / 1024} MiB snapshot limit; not stored`,
    );
    this.name = 'SnapshotTooLarge';
  }
}

/** Throws SnapshotTooLarge if a fetched page is too big to store. */
export function assertSnapshotSize(result: FetchResult, limit = MAX_SNAPSHOT_BYTES): void {
  const markdownBytes = Buffer.byteLength(result.markdown, 'utf8');
  if (markdownBytes > limit) throw new SnapshotTooLarge(markdownBytes, limit, result.creditsUsed);
  const rawBytes = Buffer.byteLength(JSON.stringify(result.raw ?? null), 'utf8');
  if (rawBytes > 2 * limit) throw new SnapshotTooLarge(rawBytes, 2 * limit, result.creditsUsed);
}

/** sha256 hex of already-normalized text. */
export function contentHash(normalizedText: string): string {
  return createHash('sha256').update(normalizedText, 'utf8').digest('hex');
}

/** Hash of a snapshot's normalized content (no ignore patterns). */
export function snapshotHash(markdown: string): string {
  return contentHash(normalize(markdown).text);
}

/** Shown on the watch when its ignore patterns had to be skipped. */
export const IGNORE_SKIPPED_WARNING =
  'Warning: ignore patterns took too long and were skipped for this check. Simplify them.';

export type CrawlOutcome = {
  snapshot: Snapshot;
  /** The meaningful change since the previous snapshot, if any. */
  change: Change | null;
};

/**
 * Fetch a watch's page once, store a snapshot, detect changes against the
 * previous snapshot and mark the watch `ok`, all in one transaction.
 * On failure it throws and leaves the watch untouched, so a queue can retry
 * before deciding the failure is final (see `recordCrawlFailure`).
 */
export async function crawlWatch(
  db: Db,
  fetcher: PageFetcher,
  watchId: string,
  runner: RegexRunner = sharedRegexRunner(),
): Promise<CrawlOutcome> {
  const [watch] = await db.select().from(watches).where(eq(watches.id, watchId));
  if (!watch) throw new WatchNotFound(watchId);
  // Last line of defence for demo data: checked before any API call.
  if (watch.isDemo) throw new DemoWatchNotCrawlable(watchId);

  const result = await fetcher.fetchPage(watch.url);
  assertSnapshotSize(result);
  return storeFetchResult(db, watch, result, runner);
}

/**
 * Store an already-fetched page as a snapshot, detect changes against the
 * previous one and mark the watch `ok`, in one transaction. Makes no API
 * calls. `crawlWatch` uses it after fetching; `pnpm seed:demo` uses it
 * directly with scripted page versions. `rules` is only ever set by the
 * benchmark, to replay snapshots with an older version of the noise rules.
 */
export async function storeFetchResult(
  db: Db,
  watch: Watch,
  result: FetchResult,
  runner: RegexRunner = sharedRegexRunner(),
  rules: RulesVersion = CURRENT_RULES,
): Promise<CrawlOutcome> {
  const watchId = watch.id;
  const patterns = watch.ignorePatterns;
  const opts = { countdowns: watch.maskCountdowns };
  const current = await normalizeForWatch(result.markdown, patterns, runner, rules, opts);
  let ignoreSkipped = current.ignoreSkipped;

  return db.transaction(async (tx) => {
    const [previous] = await tx
      .select()
      .from(snapshots)
      .where(eq(snapshots.watchId, watchId))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1);
    const [snapshot] = await tx
      .insert(snapshots)
      .values({
        watchId,
        contentMarkdown: result.markdown,
        contentHash: contentHash(current.normalized.text),
        rawResponse: result.raw,
        latencyMs: result.latencyMs,
        creditsUsed: result.creditsUsed,
      })
      .returning();
    const change = await detectAndStoreChange(tx, previous ?? null, snapshot!, {
      // v1/v2 replay exactly as benchmarked; v3 never hides dates or added items.
      churnGuard: rules === 'v3' ? { countdownsMasked: watch.maskCountdowns } : null,
      normalizePair: async (prevMd, curMd) => {
        const pair = await normalizePairForWatch(prevMd, curMd, patterns, runner, rules, opts);
        ignoreSkipped ||= pair.ignoreSkipped;
        return pair;
      },
    });
    await tx
      .update(watches)
      .set({
        lastCheckedAt: snapshot!.fetchedAt,
        lastStatus: 'ok',
        // A slow ignore pattern doesn't fail the check, but the user should know.
        lastError: ignoreSkipped ? IGNORE_SKIPPED_WARNING : null,
      })
      .where(eq(watches.id, watchId));
    return { snapshot: snapshot!, change };
  });
}

/** Mark a watch as failed: `last_status = 'error'` with the error message. */
export async function recordCrawlFailure(db: Db, watchId: string, err: unknown): Promise<void> {
  await db
    .update(watches)
    .set({
      lastCheckedAt: new Date(),
      lastStatus: 'error',
      lastError: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    })
    .where(eq(watches.id, watchId));
}

/**
 * One-shot crawl for `pnpm fetch-once`: like `crawlWatch`, but a failure is
 * final, so the watch is marked `error` right away and the error rethrown.
 */
export async function takeSnapshot(
  db: Db,
  fetcher: PageFetcher,
  watchId: string,
): Promise<CrawlOutcome> {
  try {
    return await crawlWatch(db, fetcher, watchId);
  } catch (err) {
    if (!(err instanceof WatchNotFound) && !(err instanceof DemoWatchNotCrawlable)) {
      await recordCrawlFailure(db, watchId, err);
    }
    throw err;
  }
}
