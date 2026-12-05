/**
 * Day-6 benchmark. REAL Context.dev calls: about 1 credit per fetch, hard cap
 * CREDIT_CAP for the whole run (see docs/REPORT.md for the approved plan).
 *
 *   pnpm bench:run status        what's recorded so far, credits spent, next round
 *   pnpm bench:run round <A-F>   fetch one round now
 *   pnpm bench:run collect       run every remaining round on schedule (long-running,
 *                                resumable: just start it again after a restart)
 *
 * Data goes to the bench database (BENCH_DATABASE_URL, default pagewatch_bench)
 * and to bench/results/<run>.json.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { openBenchDb, redactDatabaseUrl } from '../src/bench/db.js';
import { FileResultsStore } from '../src/bench/results.js';
import {
  BenchStopped,
  collect,
  CREDIT_CAP,
  creditsSpent,
  pagesForRound,
  ROUNDS,
  roundDueAt,
  runRound,
  type BenchDeps,
} from '../src/bench/run.js';
import { SitesFileSchema } from '../src/bench/sites.js';
import { loadConfig } from '../src/config.js';
import { ContextDevFetcher } from '../src/contextdev/client.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';

const SITES_FILE = 'bench/sites.json';
const RESULTS_DIR = 'bench/results';

/** Continue the latest run if there is one, else start one named after today (UTC). */
function resultsPath(): string {
  const existing = existsSync(RESULTS_DIR)
    ? readdirSync(RESULTS_DIR)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
    : [];
  const name = existing.at(-1) ?? `${new Date().toISOString().slice(0, 10)}.json`;
  return `${RESULTS_DIR}/${name}`;
}

const [command, arg] = process.argv.slice(2);
const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
const path = resultsPath();
const runId = path.slice(RESULTS_DIR.length + 1, -'.json'.length);
const store = new FileResultsStore(path, { runId, creditCap: CREDIT_CAP, sitesFile: SITES_FILE });

function status() {
  const records = store.records();
  console.log(`Run ${runId} (${path}): ${records.length} fetch(es) recorded.`);
  console.log(`Credits counted against the cap: ${creditsSpent(records)} / ${CREDIT_CAP}`);
  const last = records.findLast((r) => r.creditsRemaining !== null);
  if (last) console.log(`Account balance last reported: ${last.creditsRemaining}`);
  const start = records[0] ? Date.parse(records[0].at) : null;
  for (const round of ROUNDS) {
    const want = pagesForRound(sites, round).length;
    const have = records.filter((r) => r.round === round.id).length;
    const due = start === null ? 'when started' : new Date(roundDueAt(start, round)).toISOString();
    console.log(`  round ${round.id}: ${have}/${want}  due ${due}`);
  }
}

if (command === 'status' || !command) {
  status();
  process.exit(0);
}
if (command !== 'round' && command !== 'collect') {
  console.error('Usage: pnpm bench:run status | round <A-F> | collect');
  process.exit(1);
}

const config = loadConfig();
const bench = await openBenchDb(config);
console.warn(
  `REAL Context.dev calls (about 1 credit each, cap ${CREDIT_CAP} for this run). ` +
    `Bench DB: ${redactDatabaseUrl(bench.url)}`,
);
const deps: BenchDeps = {
  db: bench.db,
  fetcher: new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY }),
  store,
  sites,
  log: {
    info: (m) => console.log(`${new Date().toISOString()} ${m}`),
    warn: (m) => console.warn(`${new Date().toISOString()} ${m}`),
  },
};

try {
  if (command === 'round') {
    const round = ROUNDS.find((r) => r.id === arg);
    if (!round) throw new Error(`Unknown round ${arg}; use one of ${ROUNDS.map((r) => r.id)}`);
    await runRound(deps, round);
  } else {
    await collect(deps);
  }
  status();
} catch (err) {
  if (err instanceof BenchStopped) {
    console.error(`Stopped: ${err.message}`);
    process.exitCode = 2;
  } else {
    throw err;
  }
} finally {
  await bench.close();
  await sharedRegexRunner().close();
}
