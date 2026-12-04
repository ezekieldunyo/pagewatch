import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeFetcher } from '../src/contextdev/fake.js';
import { RateLimited } from '../src/contextdev/errors.js';
import type { PageFetcher } from '../src/contextdev/client.js';
import { snapshotHash, takeSnapshot, WatchNotFound } from '../src/crawl/snapshot.js';
import { snapshots, watches } from '../src/db/schema.js';
import { createTestDb } from './helpers.js';

const { db, reset, close } = createTestDb();
beforeEach(async () => {
  await reset();
});
afterAll(async () => {
  await close();
});

async function insertWatch(url: string) {
  const [w] = await db.insert(watches).values({ url }).returning();
  return w!;
}

describe('takeSnapshot', () => {
  it('stores a snapshot from the fake fetcher and marks the watch ok', async () => {
    const watch = await insertWatch('https://example.com/');
    const fetcher = new FakeFetcher();

    const { snapshot: snap, change } = await takeSnapshot(db, fetcher, watch.id);
    expect(change).toBeNull(); // first snapshot is the baseline

    expect(fetcher.calls).toEqual(['https://example.com/']);
    expect(snap.contentMarkdown).toMatch(/Example Domain/);
    expect(snap.contentHash).toBe(snapshotHash(snap.contentMarkdown));
    expect(snap.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(snap.creditsUsed).toBe(1);
    expect(snap.rawResponse).toMatchObject({ request_id: expect.any(String) });

    const [updated] = await db.select().from(watches).where(eq(watches.id, watch.id));
    expect(updated).toMatchObject({ lastStatus: 'ok', lastError: null });
    expect(updated!.lastCheckedAt).toEqual(snap.fetchedAt);
  });

  it('marks the watch as error and stores no snapshot when the fetch fails', async () => {
    const watch = await insertWatch('https://example.com/');
    const failing: PageFetcher = {
      fetchPage: async () => {
        throw new RateLimited('Context.dev 429 RATE_LIMITED: slow down', 3, 'RATE_LIMITED');
      },
    };

    await expect(takeSnapshot(db, failing, watch.id)).rejects.toBeInstanceOf(RateLimited);

    const [updated] = await db.select().from(watches).where(eq(watches.id, watch.id));
    expect(updated!.lastStatus).toBe('error');
    expect(updated!.lastError).toMatch(/RateLimited: .*RATE_LIMITED/);
    expect(updated!.lastCheckedAt).toBeInstanceOf(Date);
    expect(await db.select().from(snapshots)).toHaveLength(0);
  });

  it('throws WatchNotFound for an unknown watch', async () => {
    await expect(
      takeSnapshot(db, new FakeFetcher(), '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(WatchNotFound);
  });
});
