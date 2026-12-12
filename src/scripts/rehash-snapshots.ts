/**
 * One-off: recompute `snapshots.content_hash` from normalized content, using
 * each watch's ignore patterns and countdown setting. Run after changing normalization rules or
 * config/boilerplate.json: `pnpm rehash-snapshots`.
 * No API calls; reads and writes the local database only.
 */
import { asc, eq, gt } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { contentHash } from '../crawl/snapshot.js';
import { createDb } from '../db/client.js';
import { snapshots, watches } from '../db/schema.js';
import { RegexRunner } from '../diff/safe-regex.js';
import { normalizeForWatch } from '../diff/watch-normalize.js';

const BATCH = 200;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);
const runner = new RegexRunner();

let lastId = FIRST_ID;
let seen = 0;
let updated = 0;
let skipped = 0;
try {
  for (;;) {
    const rows = await db
      .select({
        id: snapshots.id,
        markdown: snapshots.contentMarkdown,
        hash: snapshots.contentHash,
        patterns: watches.ignorePatterns,
        maskCountdowns: watches.maskCountdowns,
      })
      .from(snapshots)
      .innerJoin(watches, eq(watches.id, snapshots.watchId))
      .where(gt(snapshots.id, lastId))
      .orderBy(asc(snapshots.id))
      .limit(BATCH);
    if (rows.length === 0) break;
    for (const row of rows) {
      const { normalized, ignoreSkipped } = await normalizeForWatch(
        row.markdown,
        row.patterns,
        runner,
        undefined,
        { countdowns: row.maskCountdowns },
      );
      if (ignoreSkipped) skipped++;
      const hash = contentHash(normalized.text);
      if (hash !== row.hash) {
        await db.update(snapshots).set({ contentHash: hash }).where(eq(snapshots.id, row.id));
        updated++;
      }
    }
    seen += rows.length;
    lastId = rows.at(-1)!.id;
  }
  console.log(`rehash-snapshots: ${seen} snapshot(s) checked, ${updated} updated.`);
  if (skipped) console.warn(`  ${skipped} hashed without ignore patterns (patterns timed out).`);
} finally {
  await runner.close();
  await close();
}
