import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { snapshots, watches, type Watch } from '../db/schema.js';
import { parseOrThrow } from './validation.js';

// Day 1 only checks the scheme. The full SSRF guard (src/security/url-safety.ts) lands on day 2.
// Stored normalized (URL.href) so the same page isn't spelled two ways.
const HttpUrl = z
  .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
  .max(2048)
  .transform((u) => new URL(u).href);

const CreateWatchBody = z.object({
  url: HttpUrl,
  label: z.string().trim().min(1).max(200).optional(),
  // Floor of 5 minutes protects the credit budget; ceiling is 30 days.
  intervalMinutes: z.number().int().min(5).max(43_200).optional(),
});

const IdParams = z.object({ id: z.uuid() });

// Explicit aliases: drizzle renders bare column names inside sql`` in a
// single-table select, so `id` would resolve to snapshots.id here.
const latestSnapshotAt = sql<Date | null>`(
  select max(s.fetched_at) from snapshots s where s.watch_id = "watches"."id"
)`.mapWith(snapshots.fetchedAt);

function toDto(w: Watch & { latestSnapshotAt: Date | null }) {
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
    latestSnapshotAt: w.latestSnapshotAt?.toISOString() ?? null,
  };
}

export function registerWatchRoutes(app: FastifyInstance, db: Db): void {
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
        latestSnapshotAt,
      })
      .from(watches);

  app.post('/watches', async (req, reply) => {
    const body = parseOrThrow(CreateWatchBody, req.body);
    const [created] = await db
      .insert(watches)
      .values({ url: body.url, label: body.label, intervalMinutes: body.intervalMinutes })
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
