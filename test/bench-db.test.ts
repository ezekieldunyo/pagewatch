import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assertSeparateDatabase,
  BenchDatabaseError,
  benchDatabaseUrl,
  openBenchDb,
  redactDatabaseUrl,
} from '../src/bench/db.js';
import { watches } from '../src/db/schema.js';
import { TEST_DATABASE_URL } from './env.js';

const APP = 'postgres://pagewatch:pagewatch@localhost:5432/pagewatch';

describe('benchDatabaseUrl', () => {
  it('defaults to pagewatch_bench on the same server', () => {
    expect(benchDatabaseUrl({ DATABASE_URL: APP })).toBe(
      'postgres://pagewatch:pagewatch@localhost:5432/pagewatch_bench',
    );
  });

  it('uses BENCH_DATABASE_URL when set', () => {
    const bench = 'postgres://u:p@db.internal:6543/bench';
    expect(benchDatabaseUrl({ DATABASE_URL: APP, BENCH_DATABASE_URL: bench })).toBe(bench);
  });
});

describe('assertSeparateDatabase', () => {
  it('refuses the app database, even with other credentials or 127.0.0.1', () => {
    for (const same of [APP, 'postgres://other:pw@127.0.0.1/pagewatch']) {
      expect(() => assertSeparateDatabase(same, APP)).toThrow(BenchDatabaseError);
    }
  });

  it('accepts another database on the same server', () => {
    expect(() =>
      assertSeparateDatabase('postgres://pagewatch:pagewatch@localhost:5432/pagewatch_bench', APP),
    ).not.toThrow();
  });
});

describe('openBenchDb', () => {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = '/pagewatch_test_bench';
  const config = { DATABASE_URL: TEST_DATABASE_URL, BENCH_DATABASE_URL: url.href };

  const dropBenchDb = async () => {
    const admin = new URL(TEST_DATABASE_URL);
    admin.pathname = '/postgres';
    const sql = postgres(admin.href, { max: 1, onnotice: () => {} });
    await sql.unsafe('drop database if exists "pagewatch_test_bench" with (force)');
    await sql.end({ timeout: 5 });
  };
  afterAll(dropBenchDb);

  it('creates and migrates the database once, then refuses it if demo data appears', async () => {
    await dropBenchDb();
    const first = await openBenchDb(config);
    expect(first.created).toBe(true);
    expect(await first.db.select().from(watches)).toEqual([]); // migrated and empty
    await first.db.insert(watches).values({ url: 'https://example.com/', isDemo: true });
    await first.close();

    await expect(openBenchDb(config)).rejects.toThrow(/demo watch/);
  });

  it('refuses to open the app database as the bench database', async () => {
    await expect(
      openBenchDb({ DATABASE_URL: TEST_DATABASE_URL, BENCH_DATABASE_URL: TEST_DATABASE_URL }),
    ).rejects.toBeInstanceOf(BenchDatabaseError);
  });
});

describe('redactDatabaseUrl', () => {
  it('hides the password', () => {
    expect(redactDatabaseUrl('postgres://u:secret@h/db')).toBe('postgres://u:***@h/db');
  });
});
