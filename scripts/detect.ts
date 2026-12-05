/**
 * `pnpm bench:detect`: run Pagewatch's change detection on the benchmark
 * pairs, only once every round is collected and every changed pair has a
 * human label (`pnpm bench:label`). No API calls.
 *
 * Writes bench/results/<run>-detect.json and prints precision/recall for
 * normalization alone and for Pagewatch (normalization + churn suppression),
 * with the "unsure" pairs listed separately.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { openBenchDb } from '../src/bench/db.js';
import { assertReady, NotReadyForDetection, runDetection, score } from '../src/bench/detect.js';
import { LabelStore } from '../src/bench/labels.js';
import {
  detectPath,
  labelsPath,
  latestResultsPath,
  SITES_FILE,
  snapshotsRoot,
} from '../src/bench/paths.js';
import type { ResultsFile } from '../src/bench/results.js';
import { ROUNDS } from '../src/bench/run.js';
import { FileSnapshotStore } from '../src/bench/snapshot-files.js';
import { SitesFileSchema } from '../src/bench/sites.js';
import { loadConfig } from '../src/config.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';

const path = latestResultsPath();
if (!path) throw new Error('No benchmark results yet.');
const results = JSON.parse(readFileSync(path, 'utf8')) as ResultsFile;
const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
const labels = new LabelStore(labelsPath(results.runId), results.runId);

try {
  assertReady(results.fetches, sites, ROUNDS, labels);
} catch (err) {
  if (err instanceof NotReadyForDetection) {
    console.error(`Not running the detector yet: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const bench = await openBenchDb(loadConfig());
try {
  const verdicts = await runDetection({
    db: bench.db,
    records: results.fetches,
    snapshots: new FileSnapshotStore(snapshotsRoot(results.runId)),
    labels,
  });
  const out = detectPath(results.runId);
  writeFileSync(
    out,
    JSON.stringify(
      { runId: results.runId, generatedAt: new Date().toISOString(), pairs: verdicts },
      null,
      2,
    ) + '\n',
  );

  const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
  const line = (name: string, s: ReturnType<typeof score>) =>
    `${name.padEnd(34)} precision ${pct(s.precision).padStart(6)}  recall ${pct(s.recall).padStart(6)}  ` +
    `false alerts ${s.fp}/${s.fp + s.tn} (${pct(s.falsePositiveRate)})  missed ${s.fn}`;
  const counted = verdicts.filter((v) => v.label !== 'unsure');
  console.log(`Wrote ${out}: ${verdicts.length} pairs.`);
  console.log(
    `Labels: ${counted.filter((v) => v.label === 'real').length} real, ` +
      `${counted.filter((v) => v.label === 'noise' && v.labelSource === 'human').length} noise, ` +
      `${verdicts.filter((v) => v.labelSource === 'identical').length} byte-identical (noise), ` +
      `${verdicts.length - counted.length} unsure (excluded below)`,
  );
  console.log(
    line(
      'Normalization only',
      score(verdicts, (v) => v.normalizedChanged),
    ),
  );
  console.log(
    line(
      'Pagewatch (normalization + churn)',
      score(verdicts, (v) => v.alerted),
    ),
  );

  const unsure = verdicts.filter((v) => v.label === 'unsure');
  if (unsure.length) {
    console.log('\nUnsure pairs (not scored):');
    for (const v of unsure) {
      console.log(
        `  ${v.id}: normalization ${v.normalizedChanged ? 'changed' : 'unchanged'}, ` +
          `Pagewatch ${v.alerted ? `alerted ("${v.summary}")` : 'no alert'}`,
      );
    }
  }
} finally {
  await bench.close();
  await sharedRegexRunner().close();
}
