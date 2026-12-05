import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { openDestination } from '../src/alerts/destination-secrets.js';
import { demoUrls, seedDemo } from '../src/demo/seed.js';
import { changes, deliveries, destinations, snapshots, watches } from '../src/db/schema.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';
import { StoredDiffSchema } from '../src/shared/api.js';
import { createTestDb, testSecrets } from './helpers.js';

const { db, reset, close } = createTestDb();

beforeEach(reset);
afterAll(async () => {
  await sharedRegexRunner().close();
  await close();
});

describe('seedDemo', () => {
  it('builds a week of history through the real pipeline, with no API calls', async () => {
    const { watchIds, changeIds } = await seedDemo(db, testSecrets);
    expect(watchIds).toHaveLength(4);
    expect(changeIds).toHaveLength(5);

    const rows = await db.select().from(changes).where(inArray(changes.id, changeIds));
    const diffs = rows.map((r) => StoredDiffSchema.parse(r.diff));
    // The rotating "deal of the day" is suppressed, so the noise toggle has something to show.
    expect(diffs.some((d) => d.suppressed.length > 0)).toBe(true);
    // The hostile forum comment is stored as plain text for the XSS demo.
    expect(JSON.stringify(diffs)).toContain('<img src=x onerror=');
    // Only the date / cookie banner changed between two pricing fetches: no change row there.
    const pricing = (await db.select().from(watches).where(eq(watches.url, demoUrls()[0]!)))[0]!;
    expect(await db.select().from(snapshots).where(eq(snapshots.watchId, pricing.id))).toHaveLength(
      4,
    );
    expect(rows.filter((r) => r.watchId === pricing.id)).toHaveLength(2);

    const statuses = (await db.select().from(deliveries)).map((d) => d.status).sort();
    expect(statuses).toContain('failed');
    expect(statuses).not.toContain('pending'); // nothing the worker would try to send
    for (const d of await db.select().from(destinations)) {
      expect(() => openDestination(testSecrets, d)).not.toThrow(); // credentials sealed
    }
  });

  it('replaces only its own data when run again', async () => {
    const [mine] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
    await seedDemo(db, testSecrets);
    await seedDemo(db, testSecrets);
    const all = await db.select({ url: watches.url }).from(watches);
    expect(all).toHaveLength(5);
    expect(all.map((w) => w.url)).toContain(mine!.url);
    expect(await db.select().from(changes)).toHaveLength(5);
  });
});
