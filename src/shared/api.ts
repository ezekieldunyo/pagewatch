/**
 * The HTTP API's response shapes and a few inputs, shared by the server and
 * the dashboard (`web/`). The server types its DTOs against these, and the
 * dashboard parses every response with them, so the two can't drift apart.
 *
 * Browser-safe: this file must not import Node modules or server code.
 */
import { z } from 'zod';

export const API_PREFIX = '/api';
/** Header the dashboard sends on every state-changing request (CSRF). */
export const CSRF_HEADER = 'x-csrf-token';
/** A crawl costs about this many credits (Context.dev reports the exact cost afterwards). */
export const ESTIMATED_CREDITS_PER_CHECK = 1;

const isoDate = z.string();

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  /** For `unsafe_url`: why the URL was refused (see UnsafeReason). */
  reason: z.string().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// --- auth ----------------------------------------------------------------------

export const LoginInputSchema = z.object({ password: z.string().min(1).max(1024) });
export const SessionSchema = z.object({ csrfToken: z.string() });
export type Session = z.infer<typeof SessionSchema>;

// --- watches -------------------------------------------------------------------

export const WatchSchema = z.object({
  id: z.uuid(),
  url: z.string(),
  label: z.string().nullable(),
  intervalMinutes: z.number().int(),
  active: z.boolean(),
  createdAt: isoDate,
  lastCheckedAt: isoDate.nullable(),
  lastStatus: z.enum(['ok', 'error']).nullable(),
  lastError: z.string().nullable(),
  ignorePatterns: z.array(z.string()),
  /** Ignore countdowns like "12 days left" (rules v3). */
  maskCountdowns: z.boolean(),
  latestSnapshotAt: isoDate.nullable(),
  /** Meaningful changes detected in the last 7 days. */
  changesLast7Days: z.number().int(),
  /** Seeded demo data: never crawled. */
  isDemo: z.boolean(),
});
export type WatchDto = z.infer<typeof WatchSchema>;
export const WatchListSchema = z.object({ watches: z.array(WatchSchema) });

export const CheckNowSchema = z.object({
  queued: z.boolean(),
  estimatedCredits: z.number(),
  credits: z.object({ remaining: z.number(), budget: z.number() }).nullable(),
});
export type CheckNowDto = z.infer<typeof CheckNowSchema>;

// --- history -------------------------------------------------------------------

export const WordPartSchema = z.object({
  value: z.string(),
  added: z.boolean().optional(),
  removed: z.boolean().optional(),
});
const located = { section: z.string().nullable(), key: z.string() };
export const BlockChangeSchema = z.discriminatedUnion('kind', [
  z.object({ ...located, kind: z.literal('added'), text: z.string() }),
  z.object({ ...located, kind: z.literal('removed'), text: z.string() }),
  z.object({
    ...located,
    kind: z.literal('modified'),
    before: z.string(),
    after: z.string(),
    words: z.array(WordPartSchema),
  }),
]);
export type BlockChangeDto = z.infer<typeof BlockChangeSchema>;
export const StoredDiffSchema = z.object({
  blocks: z.array(BlockChangeSchema),
  suppressed: z.array(BlockChangeSchema).default([]),
});

export const ChangeSummarySchema = z.object({
  id: z.uuid(),
  detectedAt: isoDate,
  summary: z.string(),
  fromSnapshotId: z.uuid(),
  toSnapshotId: z.uuid(),
});
export const ChangePageSchema = z.object({
  changes: z.array(ChangeSummarySchema),
  nextCursor: z.string().nullable(),
});
export const ChangeDetailSchema = ChangeSummarySchema.extend({
  watchId: z.uuid(),
  diff: StoredDiffSchema,
});
export type ChangeDetailDto = z.infer<typeof ChangeDetailSchema>;

export const SnapshotSchema = z.object({
  id: z.uuid(),
  fetchedAt: isoDate,
  contentHash: z.string(),
  contentMarkdown: z.string(),
  latencyMs: z.number(),
  creditsUsed: z.number().nullable(),
});
export const SnapshotPageSchema = z.object({
  snapshots: z.array(SnapshotSchema),
  nextCursor: z.string().nullable(),
});

// --- alerts --------------------------------------------------------------------

export const DestinationTypeSchema = z.enum(['webhook', 'slack', 'email']);
export const DestinationSchema = z.object({
  id: z.uuid(),
  watchId: z.uuid().nullable(),
  type: DestinationTypeSchema,
  /** `{ url }` (Slack URLs redacted) or `{ to }`. */
  config: z.union([z.object({ url: z.string() }), z.object({ to: z.string() })]),
  active: z.boolean(),
  signed: z.boolean(),
  createdAt: isoDate,
});
export type DestinationDto = z.infer<typeof DestinationSchema>;
export const DestinationListSchema = z.object({ destinations: z.array(DestinationSchema) });
/** POST /destinations: the only response that ever contains a webhook secret. */
export const CreatedDestinationSchema = DestinationSchema.extend({
  secret: z.string().optional(),
});

export const TestSendSchema = z.object({
  id: z.string(),
  delivered: z.boolean(),
  responseStatus: z.number().nullable(),
  error: z.string().nullable(),
});

export const DeliverySchema = z.object({
  id: z.uuid(),
  changeId: z.uuid(),
  destinationId: z.uuid(),
  status: z.enum(['pending', 'delivered', 'failed']),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  responseStatus: z.number().nullable(),
  lastAttemptAt: isoDate.nullable(),
  nextAttemptAt: isoDate.nullable(),
  deliveredAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type DeliveryDto = z.infer<typeof DeliverySchema>;
export const DeliveryListSchema = z.object({ deliveries: z.array(DeliverySchema) });

// --- health --------------------------------------------------------------------

export const CreditStatusSchema = z.object({
  date: z.string(),
  used: z.number(),
  budget: z.number(),
  remaining: z.number(),
});
export const HealthSchema = z.object({
  status: z.enum(['ok', 'error']),
  checks: z.object({ database: z.enum(['ok', 'error']), redis: z.enum(['ok', 'error']) }),
  credits: CreditStatusSchema.nullable().optional(),
});
