import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { CreditLedger } from '../src/credits.js';
import { watches } from '../src/db/schema.js';
import { createBullConnection, createCrawlQueue } from '../src/queue.js';
import { schedulerTick } from '../src/scheduler.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps } from './helpers.js';

const PREFIX = 'pagewatch-test';
const KEY_PREFIX = 'pagewatch-test:credits:';
const { db, reset, close } = createTestDb();
const connection = createBullConnection(TEST_REDIS_URL);
const queue = createCrawlQueue(connection, PREFIX);
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const DAY = new Date('2026-12-04T12:00:00Z');
const ledger = (budget: number, now = () => DAY) =>
  new CreditLedger(connection, budget, { keyPrefix: KEY_PREFIX, now });

beforeEach(async () => {
  await reset();
  await queue.obliterate({ force: true });
  const keys = await connection.keys(`${KEY_PREFIX}*`);
  if (keys.length) await connection.del(...keys);
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await close();
});

async function insertWatches(n: number) {
  await db
    .insert(watches)
    .values(Array.from({ length: n }, (_, i) => ({ url: `https://w${i}.example.com/` })));
}

describe('CreditLedger', () => {
  it('counts credits per UTC day', async () => {
    let now = new Date('2026-12-04T23:59:00Z');
    const l = ledger(50, () => now);
    await l.record(1);
    await l.record(2);
    expect(await l.status()).toEqual({ date: '2026-12-04', used: 3, budget: 50, remaining: 47 });
    now = new Date('2026-12-05T00:00:30Z');
    expect(await l.status()).toEqual({ date: '2026-12-05', used: 0, budget: 50, remaining: 50 });
  });

  it('never reports negative remaining', async () => {
    const l = ledger(2);
    await l.record(5);
    expect((await l.status()).remaining).toBe(0);
  });

  it('sets an expiry so old days clean themselves up', async () => {
    await ledger(50).record(1);
    const ttl = await connection.ttl(`${KEY_PREFIX}2026-12-04`);
    expect(ttl).toBeGreaterThan(24 * 3600);
  });
});

describe('budget guard in the scheduler', () => {
  it('stops enqueuing when the budget is spent', async () => {
    await insertWatches(3);
    const credits = ledger(10);
    await credits.record(10);

    const result = await schedulerTick({ db, queue, credits, log: quiet }, DAY);

    expect(result).toEqual({ status: 'ok', due: 3, enqueued: 0, heldForBudget: 3 });
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 0 });
  });

  it('queues only as many as the remaining budget allows', async () => {
    await insertWatches(5);
    const credits = ledger(10);
    await credits.record(8);

    const result = await schedulerTick({ db, queue, credits, log: quiet }, DAY);
    expect(result).toEqual({ status: 'ok', due: 5, enqueued: 2, heldForBudget: 3 });

    // Jobs already queued count against the budget, so the next tick adds none.
    const next = await schedulerTick({ db, queue, credits, log: quiet }, DAY);
    expect(next).toMatchObject({ due: 3, enqueued: 0, heldForBudget: 3 });
  });

  it('logs a clear warning when it holds watches back', async () => {
    await insertWatches(1);
    const credits = ledger(0);
    const warnings: string[] = [];
    await schedulerTick(
      { db, queue, credits, log: { ...quiet, warn: (m: string) => warnings.push(m) } },
      DAY,
    );
    expect(warnings).toEqual([
      expect.stringMatching(/daily credit budget reached.*DAILY_CREDIT_BUDGET/),
    ]);
  });
});

describe('GET /health with a credit ledger', () => {
  it('leaves credits out for callers without a session', async () => {
    const credits = ledger(50, () => new Date());
    await credits.record(3);
    const app = buildApp({ db, ...testAppDeps(), redis: connection, credits });
    try {
      for (const cookie of [undefined, 'pw_session=forged-token']) {
        const res = await app.inject({
          method: 'GET',
          url: '/health',
          headers: cookie ? { cookie } : {},
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
          status: 'ok',
          checks: { database: 'ok', redis: 'ok' },
        });
      }
    } finally {
      await app.close();
    }
  });

  it("reports today's credit use and remaining budget to a logged-in admin", async () => {
    const credits = ledger(50, () => new Date());
    await credits.record(3);
    const app = buildApp({ db, ...testAppDeps(), redis: connection, credits });
    try {
      const res = await authed(app)({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json().credits).toEqual({
        date: new Date().toISOString().slice(0, 10),
        used: 3,
        budget: 50,
        remaining: 47,
      });
    } finally {
      await app.close();
    }
  });
});
