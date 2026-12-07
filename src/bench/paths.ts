/** Where the benchmark keeps its files. */
import { existsSync, readdirSync } from 'node:fs';
import { SNAPSHOTS_DIR } from './snapshot-files.js';

export const SITES_FILE = 'bench/sites.json';
export const RESULTS_DIR = 'bench/results';
export const LABELS_DIR = 'bench/labels';

const RUN_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

/** The most recent run's results file, or null if there is none. */
export function latestResultsPath(): string | null {
  if (!existsSync(RESULTS_DIR)) return null;
  const runs = readdirSync(RESULTS_DIR)
    .filter((f) => RUN_FILE.test(f))
    .sort();
  return runs.length ? `${RESULTS_DIR}/${runs.at(-1)}` : null;
}

export const runIdOf = (resultsPath: string) =>
  resultsPath.match(/(\d{4}-\d{2}-\d{2})\.json$/)![1]!;
export const snapshotsRoot = (runId: string) => `${SNAPSHOTS_DIR}/${runId}`;
export const labelsPath = (runId: string) => `${LABELS_DIR}/${runId}.json`;
/** Detector verdicts for one run with one version of the noise rules. */
export const detectPath = (runId: string, rules: string) =>
  `${RESULTS_DIR}/${runId}-detect-${rules}.json`;
export const resultsPathOf = (runId: string) => `${RESULTS_DIR}/${runId}.json`;

/** Every run's results file, oldest first. */
export function allResultsPaths(): string[] {
  if (!existsSync(RESULTS_DIR)) return [];
  return readdirSync(RESULTS_DIR)
    .filter((f) => RUN_FILE.test(f))
    .sort()
    .map((f) => `${RESULTS_DIR}/${f}`);
}
