import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { snapshots, watches, type Watch } from '../db/schema.js';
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
});

const UpdateWatchBody = z
  .object({
    label: Label.nullable().optional(),
    intervalMinutes: IntervalMinutes.optional(),
    active: z.boolean().optional(),
    ignorePatterns: z.array(IgnorePattern).max(MAX_PATTERNS).optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to update' });

const IdParams = z.object({ id: z.uuid() });

// Explicit aliases: drizzle renders bare column names inside sql`` in a
// single-table select, so `id` would resolve to snapshots.id here.
const latestSnapshotAt = sql<Date | null>`(
  select max(s.fetched_at) from snapshots s where s.watch_id = "watches"."id"
)`.mapWith(snapshots.fetchedAt);

function toDto(w: Omit<Watch, 'lastEnqueuedAt'> & { latestSnapshotAt: Date | null }) {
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
    latestSnapshotAt: w.latestSnapshotAt?.toISOString() ?? null,
  };
}

export function registerWatchRoutes(
  app: FastifyInstance,
  db: Db,
  urlSafety: UrlSafetyOptions = {},
): void {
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
        latestSnapshotAt,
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
      })
      .returning();
    return reply.code(201).send(toDto({ ...created!, latestSnapshotAt: null }));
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
}
