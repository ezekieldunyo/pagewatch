/**
 * Day-6 benchmark. REAL Context.dev calls: about 1 credit per fetch, hard cap
 * CREDIT_CAP for the whole run (see docs/REPORT.md for the approved plan).
 *
 *   pnpm bench:run status        what's recorded so far, credits spent, next round
 *   pnpm bench:run round <A-F>   fetch one round now
 *   pnpm bench:run collect       run every remaining round on schedule (long-running,
 *                                resumable: just start it again after a restart)
 *
 * Page text goes to bench/snapshots/<run>/ (git-ignored, never committed) and
 * measurements to bench/results/<run>.json. Change detection does not run
 * here: label the pairs with `pnpm bench:label`, then run `pnpm bench:detect`.
 */
import { readFileSync } from 'node:fs';
import {
  latestResultsPath,
  RESULTS_DIR,
  runIdOf,
  SITES_FILE,
  snapshotsRoot,
} from '../src/bench/paths.js';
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
import { FileSnapshotStore } from '../src/bench/snapshot-files.js';
import { loadConfig } from '../src/config.js';
import { ContextDevFetcher } from '../src/contextdev/client.js';

/** Continue the latest run if there is one, else start one named after today (UTC). */
const resultsPath = () =>
  latestResultsPath() ?? `${RESULTS_DIR}/${new Date().toISOString().slice(0, 10)}.json`;

const [command, arg] = process.argv.slice(2);
const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
const path = resultsPath();
const runId = runIdOf(path);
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
console.warn(`REAL Context.dev calls (about 1 credit each, cap ${CREDIT_CAP} for this run).`);
const deps: BenchDeps = {
  snapshots: new FileSnapshotStore(snapshotsRoot(runId)),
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
}
