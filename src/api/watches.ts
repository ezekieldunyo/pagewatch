import type { Queue } from 'bullmq';
import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CreditLedger } from '../credits.js';
import type { Db } from '../db/client.js';
import { snapshots, watches, type Watch } from '../db/schema.js';
import { enqueueCrawls, type CrawlJobData } from '../queue.js';
import { ESTIMATED_CREDITS_PER_CHECK, type CheckNowDto, type WatchDto } from '../shared/api.js';
import { MAX_PATTERNS, validatePattern } from '../diff/safe-regex.js';
import { assertSafeUrl, UnsafeUrlError, type UrlSafetyOptions } from '../security/url-safety.js';
import { parseOrThrow } from './validation.js';

// Shape check only. The SSRF guard (DNS + address ranges) runs in the handler.
const HttpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).max(2048);

const Label = z.string().trim().min(1).max(200);
// Floor of 15 minutes protects the credit budget; ceiling is 30 days.
const IntervalMinutes = z.number().int().min(15).max(43_200);
// User regexes: length-capped and compiled here; run with a time limit (src/diff/safe-regex.ts).
const IgnorePattern = z.string().superRefine((p, ctx) => {
  const problem = validatePattern(p);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

const CreateWatchBody = z.object({
  url: HttpUrl,
  label: Label.optional(),
  intervalMinutes: IntervalMinutes.optional(),
  ignorePatterns: z.array(IgnorePattern).max(MAX_PATTERNS).optional(),
  maskCountdowns: z.boolean().optional(),
});

const UpdateWatchBody = z
  .object({
    label: Label.nullable().optional(),
    intervalMinutes: IntervalMinutes.optional(),
    active: z.boolean().optional(),
    ignorePatterns: z.array(IgnorePattern).max(MAX_PATTERNS).optional(),
    maskCountdowns: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to update' });

const IdParams = z.object({ id: z.uuid() });

const DEMO_REFUSAL = {
  error: 'demo_watch',
  message: 'Demo watches point at fictional pages and are never crawled.',
};

// Explicit aliases: drizzle renders bare column names inside sql`` in a
// single-table select, so `id` would resolve to snapshots.id here.
const latestSnapshotAt = sql<Date | null>`(
  select max(s.fetched_at) from snapshots s where s.watch_id = "watches"."id"
)`.mapWith(snapshots.fetchedAt);

const changesLast7Days = sql<number>`(
  select count(*) from changes c
  where c.watch_id = "watches"."id" and c.detected_at > now() - interval '7 days'
)`.mapWith(Number);

type WatchRow = Omit<Watch, 'lastEnqueuedAt'> & {
  latestSnapshotAt: Date | null;
  changesLast7Days: number;
};

function toDto(w: WatchRow): WatchDto {
  return {
    id: w.id,
    url: w.url,
    label: w.label,
    intervalMinutes: w.intervalMinutes,
    active: w.active,
    createdAt: w.createdAt.toISOString(),
    lastCheckedAt: w.lastCheckedAt?.toISOString() ?? null,
    lastStatus: w.lastStatus,
    lastError: w.lastError,
    ignorePatterns: w.ignorePatterns,
    maskCountdowns: w.maskCountdowns,
    latestSnapshotAt: w.latestSnapshotAt?.toISOString() ?? null,
    changesLast7Days: w.changesLast7Days,
    isDemo: w.isDemo,
  };
}

export type WatchRouteDeps = {
  db: Db;
  urlSafety?: UrlSafetyOptions;
  /** For POST /watches/:id/check. Without it, that route answers 501. */
  crawlQueue?: Queue<CrawlJobData>;
  /** Checked before a manual crawl, so "Check now" can't overspend the daily budget. */
  credits?: CreditLedger;
};

export function registerWatchRoutes(app: FastifyInstance, deps: WatchRouteDeps): void {
  const { db, urlSafety = {} } = deps;
  const selectWatch = () =>
    db
      .select({
        id: watches.id,
        url: watches.url,
        label: watches.label,
        intervalMinutes: watches.intervalMinutes,
        active: watches.active,
        createdAt: watches.createdAt,
        lastCheckedAt: watches.lastCheckedAt,
        lastStatus: watches.lastStatus,
        lastError: watches.lastError,
        ignorePatterns: watches.ignorePatterns,
        maskCountdowns: watches.maskCountdowns,
        isDemo: watches.isDemo,
        latestSnapshotAt,
        changesLast7Days,
      })
      .from(watches);

  app.post('/watches', async (req, reply) => {
    const body = parseOrThrow(CreateWatchBody, req.body);
    let url: URL;
    try {
      url = await assertSafeUrl(body.url, urlSafety);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return reply
          .code(400)
          .send({ error: 'unsafe_url', reason: err.reason, message: err.message });
      }
      throw err;
    }
    // Stored normalized (URL.href) so the same page isn't spelled two ways.
    const [created] = await db
      .insert(watches)
      .values({
        url: url.href,
        label: body.label,
        intervalMinutes: body.intervalMinutes,
        ignorePatterns: body.ignorePatterns,
        maskCountdowns: body.maskCountdowns,
      })
      .returning();
    return reply
      .code(201)
      .send(toDto({ ...created!, latestSnapshotAt: null, changesLast7Days: 0 }));
  });

  app.get('/watches', async () => {
    const rows = await selectWatch().orderBy(desc(watches.createdAt));
    return { watches: rows.map(toDto) };
  });

  app.get('/watches/:id', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const [row] = await selectWatch().where(eq(watches.id, id));
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Watch not found' });
    return toDto(row);
  });

  app.patch('/watches/:id', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const body = parseOrThrow(UpdateWatchBody, req.body);
    if (body.active === true) {
      const [w] = await db
        .select({ isDemo: watches.isDemo })
        .from(watches)
        .where(eq(watches.id, id));
      if (w?.isDemo) return reply.code(409).send(DEMO_REFUSAL);
    }
    const updated = await db
      .update(watches)
      .set(body)
      .where(eq(watches.id, id))
      .returning({ id: watches.id });
    if (updated.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'Watch not found' });
    }
    const [row] = await selectWatch().where(eq(watches.id, id));
    return toDto(row!);
  });

  app.delete('/watches/:id', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const deleted = await db
      .delete(watches)
      .where(eq(watches.id, id))
      .returning({ id: watches.id });
    if (deleted.length === 0) {
      return reply.code(404).send({ error: 'not_found', message: 'Watch not found' });
    }
    return reply.code(204).send();
  });

  /**
   * "Check now": queue one crawl for this watch, outside its schedule. It uses
   * the same job ID scheme as the scheduler, so a double click (or a click
   * during a scheduled crawl in the same minute) queues one crawl, not two.
   */
  app.post(
    '/watches/:id/check',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = parseOrThrow(IdParams, req.params);
      const [w] = await db
        .select({ id: watches.id, isDemo: watches.isDemo })
        .from(watches)
        .where(eq(watches.id, id));
      if (!w) return reply.code(404).send({ error: 'not_found', message: 'Watch not found' });
      if (w.isDemo) return reply.code(409).send(DEMO_REFUSAL);
      if (!deps.crawlQueue) {
        return reply
          .code(501)
          .send({ error: 'not_configured', message: 'Crawling is not configured' });
      }
      const status = deps.credits ? await deps.credits.status() : null;
      if (status && status.remaining < ESTIMATED_CREDITS_PER_CHECK) {
        return reply.code(409).send({
          error: 'budget_exhausted',
          message: `Today's credit budget (${status.budget}) is used up. Try again after midnight UTC.`,
        });
      }
      const now = new Date();
      const queued = (await enqueueCrawls(deps.crawlQueue, [id], now)) > 0;
      if (queued) await db.update(watches).set({ lastEnqueuedAt: now }).where(eq(watches.id, id));
      const body: CheckNowDto = {
        queued,
        estimatedCredits: ESTIMATED_CREDITS_PER_CHECK,
        credits: status ? { remaining: status.remaining, budget: status.budget } : null,
      };
      return reply.code(202).send(body);
    },
  );
}
