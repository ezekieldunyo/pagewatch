/**
 * Loads the committed benchmark files and builds everything `pnpm analyze`
 * writes: the generated blocks of docs/REPORT.md and the SVG charts.
 * Shared by the script and by the test that keeps the report in sync.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { diffSnapshots } from '../diff/detect.js';
import { fillReport, renderSections, type AnalysisInput, type CorpusCase } from './analyze.js';
import { heldOutChart, latencyChart } from './charts.js';
import type { PairVerdict } from './detect.js';
import { detectPath, latestResultsPath, SITES_FILE } from './paths.js';
import type { ResultsFile } from './results.js';
import { SitesFileSchema } from './sites.js';

export const REPORT_FILE = 'docs/REPORT.md';
export const CORPUS_DIR = 'test/corpus';
export const CHART_FILES = {
  latency: 'docs/img/latency.svg',
  heldOut: 'docs/img/heldout-pairs.svg',
} as const;

/** Run every day-3 corpus case through the detector. */
export function loadCorpus(dir = CORPUS_DIR): CorpusCase[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .sort()
    .map((name) => {
      const read = (f: string) => readFileSync(join(dir, name, f), 'utf8');
      const expected = (JSON.parse(read('case.json')) as { changed: boolean }).changed;
      return {
        name,
        expected,
        detected: diffSnapshots(read('before.md'), read('after.md')).changed,
      };
    });
}

export class NoDetectionYet extends Error {
  constructor(path: string) {
    super(`${path} is missing. Run \`pnpm bench:detect\` first (after labelling is finished).`);
    this.name = 'NoDetectionYet';
  }
}

export function loadAnalysisInput(): AnalysisInput & { runId: string } {
  const resultsPath = latestResultsPath();
  if (!resultsPath) throw new Error('No benchmark results in bench/results/.');
  const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as ResultsFile;
  const detect = detectPath(results.runId);
  if (!existsSync(detect)) throw new NoDetectionYet(detect);
  const verdicts = (JSON.parse(readFileSync(detect, 'utf8')) as { pairs: PairVerdict[] }).pairs;
  const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
  return { runId: results.runId, records: results.fetches, verdicts, sites, corpus: loadCorpus() };
}

/**
 * File path -> the content `pnpm analyze` would write there. The report is
 * run through Prettier with the repo's config, so `pnpm lint` and
 * `pnpm analyze --check` agree on the same bytes.
 */
export async function buildOutputs(input: AnalysisInput): Promise<Map<string, string>> {
  const report = readFileSync(REPORT_FILE, 'utf8');
  const options = (await resolveConfig(resolve(REPORT_FILE))) ?? {};
  const filled = await format(fillReport(report, renderSections(input)), {
    ...options,
    filepath: REPORT_FILE,
  });
  return new Map([
    [REPORT_FILE, filled],
    [CHART_FILES.latency, latencyChart(input.records)],
    [CHART_FILES.heldOut, heldOutChart(input.verdicts, input.sites)],
  ]);
}

/** Paths whose current content differs from what `pnpm analyze` would write. */
export function staleOutputs(outputs: Map<string, string>): string[] {
  const norm = (s: string) => s.replace(/\r\n/g, '\n');
  return [...outputs]
    .filter(
      ([path, content]) => !existsSync(path) || norm(readFileSync(path, 'utf8')) !== norm(content),
    )
    .map(([path]) => path);
}
