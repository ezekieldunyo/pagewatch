import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const watchStatus = pgEnum('watch_status', ['ok', 'error']);

export const watches = pgTable('watches', {
  id: uuid('id').primaryKey().defaultRandom(),
  url: text('url').notNull(),
  label: text('label'),
  intervalMinutes: integer('interval_minutes').notNull().default(60),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  /** When the scheduler last queued a crawl. Stops re-queuing while a job waits or retries. */
  lastEnqueuedAt: timestamp('last_enqueued_at', { withTimezone: true }),
  lastStatus: watchStatus('last_status'),
  lastError: text('last_error'),
  /** Per-watch regexes; matching text is removed before comparing (see src/diff/safe-regex.ts). */
  ignorePatterns: text('ignore_patterns')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
});

export const snapshots = pgTable(
  'snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watches.id, { onDelete: 'cascade' }),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    contentMarkdown: text('content_markdown').notNull(),
    /** sha256 (hex) of the normalized content (src/diff/normalize.ts). */
    contentHash: text('content_hash').notNull(),
    /** Full Context.dev response, kept for debugging. */
    rawResponse: jsonb('raw_response'),
    latencyMs: integer('latency_ms').notNull(),
    creditsUsed: integer('credits_used'),
  },
  (t) => [index('snapshots_watch_fetched_idx').on(t.watchId, t.fetchedAt.desc())],
);

export const changes = pgTable(
  'changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watches.id, { onDelete: 'cascade' }),
    fromSnapshotId: uuid('from_snapshot_id')
      .notNull()
      .references(() => snapshots.id, { onDelete: 'cascade' }),
    toSnapshotId: uuid('to_snapshot_id')
      .notNull()
      .references(() => snapshots.id, { onDelete: 'cascade' }),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    summary: text('summary').notNull(),
    diff: jsonb('diff')
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [index('changes_watch_detected_idx').on(t.watchId, t.detectedAt.desc())],
);

/**
 * Per-watch churn history: which block positions keep changing. `history` is
 * a bitmask of the last 5 comparisons (bit 0 = latest), 1 = this block changed.
 */
export const watchNoise = pgTable(
  'watch_noise',
  {
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watches.id, { onDelete: 'cascade' }),
    blockKey: text('block_key').notNull(),
    history: integer('history').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.watchId, t.blockKey] })],
);

export type Watch = typeof watches.$inferSelect;
export type NewWatch = typeof watches.$inferInsert;
export type Snapshot = typeof snapshots.$inferSelect;
export type NewSnapshot = typeof snapshots.$inferInsert;
export type Change = typeof changes.$inferSelect;
export type WatchNoise = typeof watchNoise.$inferSelect;
