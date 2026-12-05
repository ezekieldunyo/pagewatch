/**
 * `pnpm bench:setup`: create and migrate the benchmark database
 * (BENCH_DATABASE_URL, default pagewatch_bench). No API calls.
 */
import { openBenchDb, redactDatabaseUrl } from '../bench/db.js';
import { loadConfig } from '../config.js';

const { close, url, created } = await openBenchDb(loadConfig());
await close();
console.log(
  `${created ? 'Created' : 'Using'} benchmark database ${redactDatabaseUrl(url)} (migrated, no demo data).`,
);
