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
  unique,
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
  /**
   * Ignore countdowns like "12 days left" that change by themselves (rules v3).
   * Off: every tick is a change, and churn suppression won't hide it.
   */
  maskCountdowns: boolean('mask_countdowns').notNull().default(true),
  /**
   * Created by `pnpm seed:demo`. Never crawled: the scheduler skips it,
   * crawlWatch refuses it, and the API won't activate or check it.
   */
  isDemo: boolean('is_demo').notNull().default(false),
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

/**
 * Rules v3: which exact block texts (by sha256 of the normalized text) have
 * been added and which removed in this watch's earlier comparisons. A line
 * that has done both "comes and goes" (an embed title an extraction sometimes
 * leaves out), so churn suppression may hide its repeats. Rows not touched
 * for LINE_HISTORY_DAYS (src/diff/churn.ts) are pruned.
 */
export const watchLineHistory = pgTable(
  'watch_line_history',
  {
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watches.id, { onDelete: 'cascade' }),
    textHash: text('text_hash').notNull(),
    added: boolean('added').notNull().default(false),
    removed: boolean('removed').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.watchId, t.textHash] })],
);

export const destinationType = pgEnum('destination_type', ['webhook', 'slack', 'email']);
export const deliveryStatus = pgEnum('delivery_status', ['pending', 'delivered', 'failed']);

/** Where alerts go. `watch_id` null means "every watch". */
export const destinations = pgTable(
  'destinations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id').references(() => watches.id, { onDelete: 'cascade' }),
    type: destinationType('type').notNull(),
    /** Per type: `{ url }` for webhook and slack, `{ to }` for email. See src/alerts/destinations.ts. */
    config: jsonb('config').notNull(),
    /** HMAC key for webhook signatures, generated server-side. Null for slack and email. */
    secret: text('secret'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('destinations_watch_idx').on(t.watchId)],
);

/**
 * The alert outbox: one row per (change, destination), written in the same
 * transaction as the change. A row is the source of truth for whether an
 * alert went out; the queue only decides when to try.
 */
export const deliveries = pgTable(
  'deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    changeId: uuid('change_id')
      .notNull()
      .references(() => changes.id, { onDelete: 'cascade' }),
    destinationId: uuid('destination_id')
      .notNull()
      .references(() => destinations.id, { onDelete: 'cascade' }),
    status: deliveryStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    /** When the next retry is due. The sweeper re-queues rows well past it. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    responseStatus: integer('response_status'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('deliveries_change_destination_uniq').on(t.changeId, t.destinationId),
    index('deliveries_status_idx').on(t.status, t.nextAttemptAt),
  ],
);

export type Watch = typeof watches.$inferSelect;
export type NewWatch = typeof watches.$inferInsert;
export type Snapshot = typeof snapshots.$inferSelect;
export type NewSnapshot = typeof snapshots.$inferInsert;
export type Change = typeof changes.$inferSelect;
export type WatchNoise = typeof watchNoise.$inferSelect;
export type Destination = typeof destinations.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
