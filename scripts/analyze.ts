/**
 * `pnpm analyze`: regenerate every number and chart in docs/REPORT.md from
 * committed files (bench/results, bench/sites.json, test/corpus). No API
 * calls and no database.
 *
 *   pnpm analyze           rewrite the generated blocks and docs/img/*.svg
 *   pnpm analyze --check   exit 1 if any of them is out of date (writes nothing)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  buildOutputs,
  loadAnalysisInput,
  NoDetectionYet,
  staleOutputs,
} from '../src/bench/report-files.js';

const check = process.argv.includes('--check');

let input;
try {
  input = loadAnalysisInput();
} catch (err) {
  if (err instanceof NoDetectionYet) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const outputs = await buildOutputs(input);
const runs = [input.day6, input.heldout2]
  .filter((r) => r !== null)
  .map(
    (r) =>
      `${r.runId} (${r.plan}: ${r.records.length} fetches, detect ${Object.keys(r.verdicts).join('+') || 'not run yet'})`,
  )
  .join('; ');
const stale = staleOutputs(outputs);

if (check) {
  if (stale.length) {
    console.error(`Out of date (run \`pnpm analyze\`): ${stale.join(', ')}`);
    process.exit(1);
  }
  console.log(`Runs ${runs}: REPORT.md and charts are up to date.`);
} else {
  for (const path of stale) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, outputs.get(path)!);
  }
  console.log(`Runs ${runs}; ${input.corpus.length} corpus cases.`);
  console.log(stale.length ? `Updated ${stale.join(', ')}.` : 'Everything was already up to date.');
}
