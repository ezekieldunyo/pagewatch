/**
 * Change and snapshot history:
 *   GET /watches/:id/changes     newest first, paginated, summaries only
 *   GET /changes/:id             one change with its full diff
 *   GET /watches/:id/snapshots   newest first, paginated, no raw API response
 *
 * Pagination is keyset-based (timestamp, id), not offset-based, so pages stay
 * stable while new crawls add rows. `nextCursor` is opaque to clients.
 */
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import type { StoredDiff } from '../crawl/changes.js';
import { changes, snapshots, watches } from '../db/schema.js';
import type { ChangeDetailDto } from '../shared/api.js';
import { parseOrThrow } from './validation.js';

const IdParams = z.object({ id: z.uuid() });

const Cursor = z.object({ t: z.iso.datetime(), id: z.uuid() });
type Cursor = z.infer<typeof Cursor>;

export function encodeCursor(c: { at: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ t: c.at.toISOString(), id: c.id })).toString('base64url');
}

function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z
    .string()
    .max(200)
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined) return undefined;
      const c = decodeCursor(raw);
      if (!c) ctx.addIssue({ code: 'custom', message: 'invalid cursor' });
      return c ?? undefined;
    }),
});

/**
 * Postgres keeps microseconds, JS Dates only milliseconds. Sorting and paging
 * on the millisecond-truncated time keeps the cursor exact.
 */
const ms = (time: PgColumn) => sql`date_trunc('milliseconds', ${time})`;

/** Rows strictly after the cursor in (time desc, id desc) order. */
function afterCursor(time: PgColumn, id: PgColumn, cursor: Cursor | undefined): SQL | undefined {
  if (!cursor) return undefined;
  return sql`(${ms(time)}, ${id}) < (${cursor.t}::timestamptz, ${cursor.id}::uuid)`;
}

function notFound(reply: FastifyReply, what: string) {
  return reply.code(404).send({ error: 'not_found', message: `${what} not found` });
}

export function registerHistoryRoutes(app: FastifyInstance, db: Db): void {
  const watchExists = async (id: string) =>
    (await db.select({ id: watches.id }).from(watches).where(eq(watches.id, id))).length > 0;

  app.get('/watches/:id/changes', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const { limit, cursor } = parseOrThrow(PageQuery, req.query);
    if (!(await watchExists(id))) return notFound(reply, 'Watch');

    const rows = await db
      .select({
        id: changes.id,
        detectedAt: changes.detectedAt,
        summary: changes.summary,
        fromSnapshotId: changes.fromSnapshotId,
        toSnapshotId: changes.toSnapshotId,
      })
      .from(changes)
      .where(and(eq(changes.watchId, id), afterCursor(changes.detectedAt, changes.id, cursor)))
      .orderBy(desc(ms(changes.detectedAt)), desc(changes.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      changes: page.map((c) => ({ ...c, detectedAt: c.detectedAt.toISOString() })),
      nextCursor:
        rows.length > limit && last ? encodeCursor({ at: last.detectedAt, id: last.id }) : null,
    };
  });

  app.get('/changes/:id', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const [row] = await db.select().from(changes).where(eq(changes.id, id));
    if (!row) return notFound(reply, 'Change');
    const diff = row.diff as Partial<StoredDiff>;
    const dto: ChangeDetailDto = {
      id: row.id,
      watchId: row.watchId,
      fromSnapshotId: row.fromSnapshotId,
      toSnapshotId: row.toSnapshotId,
      detectedAt: row.detectedAt.toISOString(),
      summary: row.summary,
      diff: { blocks: diff.blocks ?? [], suppressed: diff.suppressed ?? [] },
    };
    return dto;
  });

  app.get('/watches/:id/snapshots', async (req, reply) => {
    const { id } = parseOrThrow(IdParams, req.params);
    const { limit, cursor } = parseOrThrow(PageQuery, req.query);
    if (!(await watchExists(id))) return notFound(reply, 'Watch');

    const rows = await db
      .select({
        id: snapshots.id,
        fetchedAt: snapshots.fetchedAt,
        contentHash: snapshots.contentHash,
        contentMarkdown: snapshots.contentMarkdown,
        latencyMs: snapshots.latencyMs,
        creditsUsed: snapshots.creditsUsed,
      })
      .from(snapshots)
      .where(and(eq(snapshots.watchId, id), afterCursor(snapshots.fetchedAt, snapshots.id, cursor)))
      .orderBy(desc(ms(snapshots.fetchedAt)), desc(snapshots.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      snapshots: page.map((s) => ({ ...s, fetchedAt: s.fetchedAt.toISOString() })),
      nextCursor:
        rows.length > limit && last ? encodeCursor({ at: last.fetchedAt, id: last.id }) : null,
    };
  });
}
