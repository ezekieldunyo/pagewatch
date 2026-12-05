/**
 * The benchmark's own database. Benchmark runs store real snapshots of
 * third-party pages; keeping them in a separate database means they never mix
 * with the user's watches or the `pnpm seed:demo` data, and the benchmark can
 * be reset without touching either.
 */
import { count, eq } from 'drizzle-orm';
import type { Config } from '../config.js';
import { createDb, type Db } from '../db/client.js';
import { ensureDatabase, runMigrations } from '../db/migrations.js';
import { watches } from '../db/schema.js';

export const DEFAULT_BENCH_DATABASE = 'pagewatch_bench';

/** BENCH_DATABASE_URL, or DATABASE_URL with the database name `pagewatch_bench`. */
export function benchDatabaseUrl(
  config: Pick<Config, 'DATABASE_URL' | 'BENCH_DATABASE_URL'>,
): string {
  if (config.BENCH_DATABASE_URL) return config.BENCH_DATABASE_URL;
  const url = new URL(config.DATABASE_URL);
  url.pathname = `/${DEFAULT_BENCH_DATABASE}`;
  return url.href;
}

/** host:port/dbname, so two URLs with different credentials still compare equal. */
function databaseIdentity(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const host = url.hostname.toLowerCase().replace(/^127\.0\.0\.1$|^\[::1\]$/, 'localhost');
  return `${host}:${url.port || '5432'}/${decodeURIComponent(url.pathname.slice(1))}`;
}

export class BenchDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BenchDatabaseError';
  }
}

/** Refuse to benchmark into the app's own database. */
export function assertSeparateDatabase(benchUrl: string, appUrl: string): void {
  if (databaseIdentity(benchUrl) === databaseIdentity(appUrl)) {
    throw new BenchDatabaseError(
      'BENCH_DATABASE_URL points at the same database as DATABASE_URL. ' +
        'Benchmark runs need their own database (e.g. pagewatch_bench).',
    );
  }
}

/** Refuse a bench database that holds `pnpm seed:demo` data. */
export async function assertNoDemoData(db: Db): Promise<void> {
  const [row] = await db.select({ n: count() }).from(watches).where(eq(watches.isDemo, true));
  if (row && row.n > 0) {
    throw new BenchDatabaseError(
      `The benchmark database contains ${row.n} demo watch(es). ` +
        'Point BENCH_DATABASE_URL at a database that was never seeded with pnpm seed:demo.',
    );
  }
}

/**
 * Create (if needed) and migrate the benchmark database, check it's safe to
 * use, and open it.
 */
export async function openBenchDb(
  config: Pick<Config, 'DATABASE_URL' | 'BENCH_DATABASE_URL'>,
): Promise<{ db: Db; close: () => Promise<void>; url: string; created: boolean }> {
  const url = benchDatabaseUrl(config);
  assertSeparateDatabase(url, config.DATABASE_URL);
  const created = await ensureDatabase(url);
  await runMigrations(url);
  const { db, close } = createDb(url);
  try {
    await assertNoDemoData(db);
  } catch (err) {
    await close();
    throw err;
  }
  return { db, close, url, created };
}

/** The URL with any password removed, for logs. */
export function redactDatabaseUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  if (url.password) url.password = '***';
  return url.href;
}
