import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { CreditLedger, CreditStatus } from '../credits.js';
import type { Db } from '../db/client.js';

const CHECK_TIMEOUT_MS = 2_000;

async function check(fn: () => Promise<unknown>): Promise<'ok' | 'error'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'ok';
  } catch {
    return 'error';
  } finally {
    clearTimeout(timer);
  }
}

export function registerHealthRoute(
  app: FastifyInstance,
  db: Db,
  redis: Redis,
  credits?: CreditLedger,
): void {
  app.get('/health', async (_req, reply) => {
    const [database, redisStatus] = await Promise.all([
      check(() => db.execute(sql`select 1`)),
      check(() => redis.ping()),
    ]);
    const ok = database === 'ok' && redisStatus === 'ok';
    // Budget info is informational: it never makes the service unhealthy.
    let creditStatus: CreditStatus | null = null;
    if (credits && redisStatus === 'ok') {
      creditStatus = await credits.status().catch(() => null);
    }
    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'error',
      checks: { database, redis: redisStatus },
      ...(credits ? { credits: creditStatus } : {}),
    });
  });
}
