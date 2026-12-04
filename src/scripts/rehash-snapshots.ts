/**
 * One-off: recompute `snapshots.content_hash` from normalized content.
 * Run after changing the normalization rules: `pnpm rehash-snapshots`.
 * No API calls; reads and writes the local database only.
 */
import { asc, eq, gt } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { snapshotHash } from '../crawl/snapshot.js';
import { createDb } from '../db/client.js';
import { snapshots } from '../db/schema.js';

const BATCH = 200;

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);

let lastId = '';
let seen = 0;
let updated = 0;
try {
  for (;;) {
    const rows = await db
      .select({
        id: snapshots.id,
        markdown: snapshots.contentMarkdown,
        hash: snapshots.contentHash,
      })
      .from(snapshots)
      .where(gt(snapshots.id, lastId === '' ? '00000000-0000-0000-0000-000000000000' : lastId))
      .orderBy(asc(snapshots.id))
      .limit(BATCH);
    if (rows.length === 0) break;
    for (const row of rows) {
      const hash = snapshotHash(row.markdown);
      if (hash !== row.hash) {
        await db.update(snapshots).set({ contentHash: hash }).where(eq(snapshots.id, row.id));
        updated++;
      }
    }
    seen += rows.length;
    lastId = rows.at(-1)!.id;
  }
  console.log(`rehash-snapshots: ${seen} snapshot(s) checked, ${updated} updated.`);
} finally {
  await close();
}
