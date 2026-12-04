import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { PageFetcher } from '../contextdev/client.js';
import type { Db } from '../db/client.js';
import { snapshots, watches, type Snapshot } from '../db/schema.js';

export class WatchNotFound extends Error {
  constructor(readonly watchId: string) {
    super(`Watch ${watchId} not found`);
  }
}

/** sha256 hex. Day 3 replaces the input with normalized content. */
export function contentHash(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

/**
 * Fetch a watch's page once, store a snapshot and update the watch's status.
 * On failure the watch is marked `error` with the message, and the error is rethrown.
 */
export async function takeSnapshot(
  db: Db,
  fetcher: PageFetcher,
  watchId: string,
): Promise<Snapshot> {
  const [watch] = await db.select().from(watches).where(eq(watches.id, watchId));
  if (!watch) throw new WatchNotFound(watchId);

  try {
    const result = await fetcher.fetchPage(watch.url);
    return await db.transaction(async (tx) => {
      const [snapshot] = await tx
        .insert(snapshots)
        .values({
          watchId,
          contentMarkdown: result.markdown,
          contentHash: contentHash(result.markdown),
          rawResponse: result.raw,
          latencyMs: result.latencyMs,
          creditsUsed: result.creditsUsed,
        })
        .returning();
      await tx
        .update(watches)
        .set({ lastCheckedAt: snapshot!.fetchedAt, lastStatus: 'ok', lastError: null })
        .where(eq(watches.id, watchId));
      return snapshot!;
    });
  } catch (err) {
    await db
      .update(watches)
      .set({
        lastCheckedAt: new Date(),
        lastStatus: 'error',
        lastError: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      })
      .where(eq(watches.id, watchId));
    throw err;
  }
}
