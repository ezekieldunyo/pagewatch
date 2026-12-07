/**
 * Benchmark collection. REAL Context.dev calls: about 1 credit per fetch, hard
 * cap per run from its plan (see docs/REPORT.md for the approved plans).
 *
 *   pnpm bench:run start <plan>   start a new run named after today (UTC); plans: day6, heldout2
 *   pnpm bench:run status         the latest run: what's recorded, credits spent, next round
 *   pnpm bench:run round <id>     fetch one round of the latest run now
 *   pnpm bench:run collect        run every remaining round of the latest run on schedule
 *                                 (long-running, resumable: start it again after a restart)
 *
 * Page text goes to bench/snapshots/<run>/ (git-ignored, never committed) and
 * measurements to bench/results/<run>.json. Change detection does not run
 * here: label the pairs with `pnpm bench:label`, then run `pnpm bench:detect`.
 */
import { existsSync, readFileSync } from 'node:fs';
import {
  latestResultsPath,
  resultsPathOf,
  runIdOf,
  SITES_FILE,
  snapshotsRoot,
} from '../src/bench/paths.js';
import { FileResultsStore } from '../src/bench/results.js';
import {
  BenchStopped,
  collect,
  creditsSpent,
  pagesForRound,
  PLAN_IDS,
  PLANS,
  planOf,
  roundDueAt,
  runRound,
  type BenchDeps,
  type PlanId,
} from '../src/bench/run.js';
import { SitesFileSchema } from '../src/bench/sites.js';
import { FileSnapshotStore } from '../src/bench/snapshot-files.js';
import { loadConfig } from '../src/config.js';
import { ContextDevFetcher } from '../src/contextdev/client.js';

const [command, arg] = process.argv.slice(2);
const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;

if (command === 'start') {
  if (!PLAN_IDS.includes(arg as PlanId)) {
    console.error(`Usage: pnpm bench:run start <${PLAN_IDS.join('|')}>`);
    process.exit(1);
  }
  const plan = PLANS[arg as PlanId];
  const latest = latestResultsPath();
  if (latest) {
    const file = new FileResultsStore(latest).file();
    const p = planOf(file);
    const unfinished = p.rounds.some(
      (r) => file.fetches.filter((x) => x.round === r.id).length < pagesForRound(sites, r).length,
    );
    if (unfinished) {
      console.error(`Run ${file.runId} isn't finished yet; finish it before starting another.`);
      process.exit(1);
    }
  }
  const runId = new Date().toISOString().slice(0, 10);
  const path = resultsPathOf(runId);
  if (existsSync(path)) {
    console.error(`${path} already exists. One run per day: start the new one tomorrow.`);
    process.exit(1);
  }
  const store = new FileResultsStore(path, {
    runId,
    plan: plan.id,
    creditCap: plan.creditCap,
    sitesFile: SITES_FILE,
  });
  await store.save();
  const pages = plan.rounds.reduce((n, r) => n + pagesForRound(sites, r).length, 0);
  console.log(`Started run ${runId}: ${plan.title}.`);
  console.log(
    `${plan.rounds.length} rounds, ${pages} fetches planned, cap ${plan.creditCap} credits.`,
  );
  console.log('Run `pnpm bench:run collect` to collect it (uses credits).');
  process.exit(0);
}

const path = latestResultsPath();
if (!path) {
  console.error('No run yet. Start one with `pnpm bench:run start <plan>`.');
  process.exit(1);
}
const runId = runIdOf(path);
const store = new FileResultsStore(path);
const plan = planOf(store.file());

function status() {
  const records = store.records();
  console.log(`Run ${runId} (${path}): ${plan.title}`);
  console.log(`${records.length} fetch(es) recorded.`);
  console.log(`Credits counted against the cap: ${creditsSpent(records)} / ${plan.creditCap}`);
  const last = records.findLast((r) => r.creditsRemaining !== null);
  if (last) console.log(`Account balance last reported: ${last.creditsRemaining}`);
  const start = records[0] ? Date.parse(records[0].at) : null;
  for (const round of plan.rounds) {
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
  console.error('Usage: pnpm bench:run start <plan> | status | round <id> | collect');
  process.exit(1);
}

const config = loadConfig();
console.warn(
  `REAL Context.dev calls (about 1 credit each, cap ${plan.creditCap} for run ${runId}).`,
);
const deps: BenchDeps = {
  snapshots: new FileSnapshotStore(snapshotsRoot(runId)),
  fetcher: new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY }),
  store,
  sites,
  cap: plan.creditCap,
  log: {
    info: (m) => console.log(`${new Date().toISOString()} ${m}`),
    warn: (m) => console.warn(`${new Date().toISOString()} ${m}`),
  },
};

try {
  if (command === 'round') {
    const round = plan.rounds.find((r) => r.id === arg);
    if (!round) {
      throw new Error(
        `Unknown round ${arg}; use one of ${plan.rounds.map((r) => r.id).join(', ')}`,
      );
    }
    await runRound(deps, round);
  } else {
    await collect(deps, plan.rounds);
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
