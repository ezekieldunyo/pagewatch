/**
 * `pnpm bench:detect`: run Pagewatch's change detection on a run's pairs, only
 * once every round is collected and every changed pair has a human label
 * (`pnpm bench:label`). No API calls.
 *
 *   pnpm bench:detect               the latest run
 *   pnpm bench:detect --run <id>    a given run (e.g. 2026-12-05)
 *
 * Replays the snapshots once per version of the noise rules (v1, v2, v3) and
 * writes bench/results/<run>-detect-<rules>.json for each, then prints
 * precision/recall for normalization alone and for Pagewatch (normalization +
 * churn suppression), with the "unsure" pairs listed separately.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { openBenchDb } from '../src/bench/db.js';
import {
  assertReady,
  NotReadyForDetection,
  runDetection,
  score,
  type PairVerdict,
} from '../src/bench/detect.js';
import { LabelStore } from '../src/bench/labels.js';
import {
  detectPath,
  labelsPath,
  latestResultsPath,
  resultsPathOf,
  SITES_FILE,
  snapshotsRoot,
} from '../src/bench/paths.js';
import type { ResultsFile } from '../src/bench/results.js';
import { planOf } from '../src/bench/run.js';
import { FileSnapshotStore } from '../src/bench/snapshot-files.js';
import { SitesFileSchema } from '../src/bench/sites.js';
import { loadConfig } from '../src/config.js';
import { RULES_VERSIONS } from '../src/diff/normalize.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';

const runArg = process.argv.indexOf('--run');
const path = runArg === -1 ? latestResultsPath() : resultsPathOf(process.argv[runArg + 1]!);
if (!path) throw new Error('No benchmark results yet.');
const results = JSON.parse(readFileSync(path, 'utf8')) as ResultsFile;
const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
const labels = new LabelStore(labelsPath(results.runId), results.runId);

try {
  assertReady(results.fetches, sites, planOf(results).rounds, labels);
} catch (err) {
  if (err instanceof NotReadyForDetection) {
    console.error(`Not running the detector yet: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const line = (name: string, s: ReturnType<typeof score>) =>
  `${name.padEnd(34)} precision ${pct(s.precision).padStart(6)}  recall ${pct(s.recall).padStart(6)}  ` +
  `false alerts ${s.fp}/${s.fp + s.tn} (${pct(s.falsePositiveRate)})  missed ${s.fn}`;

function report(rules: string, verdicts: PairVerdict[]) {
  const counted = verdicts.filter((v) => v.label !== 'unsure');
  console.log(`\nRules ${rules}: ${verdicts.length} pairs.`);
  console.log(
    `  Labels: ${counted.filter((v) => v.label === 'real').length} real, ` +
      `${counted.filter((v) => v.label === 'noise' && v.labelSource === 'human').length} noise, ` +
      `${verdicts.filter((v) => v.labelSource === 'identical').length} byte-identical (noise), ` +
      `${verdicts.length - counted.length} unsure (excluded)`,
  );
  console.log(
    `  ${line(
      'Normalization only',
      score(verdicts, (v) => v.normalizedChanged),
    )}`,
  );
  console.log(
    `  ${line(
      'Pagewatch (normalization + churn)',
      score(verdicts, (v) => v.alerted),
    )}`,
  );
  for (const v of verdicts.filter((x) => x.label === 'unsure')) {
    console.log(
      `  unsure ${v.id}: normalization ${v.normalizedChanged ? 'changed' : 'unchanged'}, ` +
        `Pagewatch ${v.alerted ? `alerted ("${v.summary}")` : 'no alert'}`,
    );
  }
}

const bench = await openBenchDb(loadConfig());
try {
  for (const rules of RULES_VERSIONS) {
    const verdicts = await runDetection({
      db: bench.db,
      records: results.fetches,
      snapshots: new FileSnapshotStore(snapshotsRoot(results.runId)),
      labels,
      rules,
    });
    const out = detectPath(results.runId, rules);
    writeFileSync(
      out,
      JSON.stringify(
        { runId: results.runId, rules, generatedAt: new Date().toISOString(), pairs: verdicts },
        null,
        2,
      ) + '\n',
    );
    console.log(`Wrote ${out}.`);
    report(rules, verdicts);
  }
} finally {
  await bench.close();
  await sharedRegexRunner().close();
}
