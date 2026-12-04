import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { changes, deliveries, destinations, snapshots, watches } from '../src/db/schema.js';
import { createTestDb } from './helpers.js';

const { db, reset, close } = createTestDb();

beforeEach(async () => {
  await reset();
});
afterAll(async () => {
  await close();
});

async function seed() {
  const [w] = await db.insert(watches).values({ url: 'https://example.com/' }).returning();
  const snaps = await db
    .insert(snapshots)
    .values([
      { watchId: w!.id, contentMarkdown: 'a', contentHash: 'a', latencyMs: 1 },
      { watchId: w!.id, contentMarkdown: 'b', contentHash: 'b', latencyMs: 1 },
    ])
    .returning();
  const [c] = await db
    .insert(changes)
    .values({
      watchId: w!.id,
      fromSnapshotId: snaps[0]!.id,
      toSnapshotId: snaps[1]!.id,
      summary: 's',
    })
    .returning();
  const [d] = await db
    .insert(destinations)
    .values({ type: 'webhook', config: { url: 'https://hooks.example.com/x' }, secret: 'k' })
    .returning();
  return { watch: w!, change: c!, destination: d! };
}

describe('deliveries table', () => {
  it('allows one delivery per (change, destination)', async () => {
    const { change, destination } = await seed();
    await db.insert(deliveries).values({ changeId: change.id, destinationId: destination.id });
    await expect(
      db.insert(deliveries).values({ changeId: change.id, destinationId: destination.id }),
    ).rejects.toThrow();
  });

  it('defaults to pending with zero attempts, and goes away with its destination', async () => {
    const { change, destination } = await seed();
    const [row] = await db
      .insert(deliveries)
      .values({ changeId: change.id, destinationId: destination.id })
      .returning();
    expect(row).toMatchObject({ status: 'pending', attempts: 0, deliveredAt: null });
    await db.delete(destinations).where(eq(destinations.id, destination.id));
    expect(await db.select().from(deliveries)).toHaveLength(0);
  });
});
