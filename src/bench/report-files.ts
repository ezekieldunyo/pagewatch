/**
 * Loads the committed benchmark files and builds everything `pnpm analyze`
 * writes: the generated blocks of docs/REPORT.md and the SVG charts.
 * Shared by the script and by the test that keeps the report in sync.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { diffNormalized } from '../diff/detect.js';
import { normalize, RULES_VERSIONS, type RulesVersion } from '../diff/normalize.js';
import {
  fillReport,
  heldout2Ready,
  heldOutUrls,
  renderSections,
  type AnalysisInput,
  type CorpusCase,
  type RunData,
} from './analyze.js';
import { heldOutChart, latencyChart } from './charts.js';
import type { PairVerdict } from './detect.js';
import { allResultsPaths, detectPath, SITES_FILE } from './paths.js';
import type { ResultsFile } from './results.js';
import { pagesForRound, planOf, PLANS } from './run.js';
import { SitesFileSchema } from './sites.js';

export const REPORT_FILE = 'docs/REPORT.md';
export const CORPUS_DIR = 'test/corpus';
export const CHART_FILES = {
  latency: 'docs/img/latency.svg',
  heldOut1: 'docs/img/heldout-pairs.svg',
  heldOut2: 'docs/img/heldout2-pairs.svg',
} as const;

/** Run every corpus case through the detector, once per rules version. */
export function loadCorpus(dir = CORPUS_DIR): CorpusCase[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .sort()
    .map((name) => {
      const read = (f: string) => readFileSync(join(dir, name, f), 'utf8');
      const expected = (JSON.parse(read('case.json')) as { changed: boolean }).changed;
      const before = read('before.md');
      const after = read('after.md');
      const detected = Object.fromEntries(
        RULES_VERSIONS.map((rules) => [
          rules,
          diffNormalized(normalize(before, undefined, rules), normalize(after, undefined, rules))
            .changed,
        ]),
      ) as Record<RulesVersion, boolean>;
      return { name, expected, detected };
    });
}

export class NoDetectionYet extends Error {
  constructor(path: string) {
    super(`${path} is missing. Run \`pnpm bench:detect\` first (after labelling is finished).`);
    this.name = 'NoDetectionYet';
  }
}

function loadRun(path: string): RunData {
  const file = JSON.parse(readFileSync(path, 'utf8')) as ResultsFile;
  const verdicts: RunData['verdicts'] = {};
  for (const rules of RULES_VERSIONS) {
    const p = detectPath(file.runId, rules);
    if (existsSync(p)) {
      verdicts[rules] = (JSON.parse(readFileSync(p, 'utf8')) as { pairs: PairVerdict[] }).pairs;
    }
  }
  return { runId: file.runId, plan: planOf(file).id, records: file.fetches, verdicts };
}

export function loadAnalysisInput(): AnalysisInput {
  const runs = allResultsPaths().map(loadRun);
  const day6 = runs.find((r) => r.plan === 'day6');
  if (!day6) throw new Error('No day-6 run in bench/results/.');
  if (!day6.verdicts.v1) throw new NoDetectionYet(detectPath(day6.runId, 'v1'));
  const sites = SitesFileSchema.parse(JSON.parse(readFileSync(SITES_FILE, 'utf8'))).sites;
  // A run still being collected is local-only (its file is committed when it
  // finishes), so it stays out of the report until then.
  const complete = (r: RunData) =>
    PLANS[r.plan].rounds.every(
      (round) =>
        r.records.filter((x) => x.round === round.id).length >= pagesForRound(sites, round).length,
    );
  const heldout2 = runs.filter((r) => r.plan === 'heldout2' && complete(r)).at(-1) ?? null;
  return { day6, heldout2, sites, corpus: loadCorpus() };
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
  const held = heldOutUrls(input.sites);
  const outputs = new Map<string, string>([
    [REPORT_FILE, filled],
    [CHART_FILES.latency, latencyChart(input.day6.records)],
    [
      CHART_FILES.heldOut1,
      heldOutChart(
        (input.day6.verdicts.v1 ?? []).filter((v) => held.has(v.url)),
        input.sites,
        'Held-out set 1, rules v1: what Pagewatch did with each pair',
      ),
    ],
  ]);
  if (heldout2Ready(input)) {
    outputs.set(
      CHART_FILES.heldOut2,
      heldOutChart(
        (input.heldout2?.verdicts.v2 ?? []).filter((v) => held.has(v.url)),
        input.sites,
        'Held-out set 2, rules v2: what Pagewatch did with each pair',
      ),
    );
  }
  return outputs;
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
