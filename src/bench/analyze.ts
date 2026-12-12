/**
 * `pnpm analyze`: every number in docs/REPORT.md, computed from committed
 * files only (no API calls, no database):
 *
 * - bench/results/<run>.json                 fetch measurements per run
 * - bench/results/<run>-detect-<rules>.json  detector verdicts per labelled
 *                                            pair, per rules version
 *                                            (from `pnpm bench:detect`)
 * - bench/sites.json                         categories and held-out pages
 * - test/corpus/                             the development corpus
 *
 * Runs: "day6" (2026-12-05: the fetch benchmark and held-out set 1) and
 * "heldout2" (held-out set 2, collected after rules v2 were frozen). Held-out
 * set 1 is now also "dev set 2": rules v2 were built from its noise.
 *
 * The tables are written into REPORT.md between `<!-- analyze:NAME -->` and
 * `<!-- /analyze:NAME -->` markers, so the report can't drift from the data.
 */
import type { RulesVersion } from '../diff/normalize.js';
import { score, type PairVerdict } from './detect.js';
import { creditsSpent, PLANS, type FetchRecord, type PlanId } from './run.js';
import { CATEGORIES, type Site } from './sites.js';

type Category = Site['category'];

const CATEGORY_NAMES: Record<Category, string> = {
  docs: 'Docs',
  spa: 'SPAs (client-rendered)',
  ecommerce: 'E-commerce',
  news: 'News / blogs',
};

/** Nearest-rank percentile of values (unsorted is fine). Null for no values. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

export type CategoryStats = {
  category: Category;
  pages: number;
  fetches: number;
  ok: number;
  phraseFound: number;
  p50: number | null;
  p95: number | null;
  medianChars: number | null;
};

export function categoryStats(records: FetchRecord[]): CategoryStats[] {
  return CATEGORIES.map((category) => {
    const rs = records.filter((r) => r.category === category);
    const ok = rs.filter((r) => r.ok);
    const latencies = rs.flatMap((r) => (r.latencyMs === null ? [] : [r.latencyMs]));
    return {
      category,
      pages: new Set(rs.map((r) => r.url)).size,
      fetches: rs.length,
      ok: ok.length,
      phraseFound: ok.filter((r) => r.keyPhraseFound).length,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      medianChars: percentile(
        ok.flatMap((r) => (r.markdownChars === null ? [] : [r.markdownChars])),
        50,
      ),
    };
  });
}

export type CreditStats = {
  fetches: number;
  credits: number;
  perFetch: number | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  errors: number;
};

export function creditStats(records: FetchRecord[]): CreditStats {
  const sorted = [...records].sort((a, b) => a.at.localeCompare(b.at));
  // Counted the way the collector's cap counted them: 1 when the API didn't say.
  const credits = creditsSpent(sorted);
  const withBalance = sorted.filter((r) => r.creditsRemaining !== null);
  const first = withBalance[0];
  const last = withBalance.at(-1);
  return {
    fetches: sorted.length,
    credits,
    perFetch: sorted.length ? credits / sorted.length : null,
    balanceBefore: first ? first.creditsRemaining! + (first.creditsUsed ?? 0) : null,
    balanceAfter: last ? last.creditsRemaining : null,
    errors: sorted.filter((r) => !r.ok).length,
  };
}

/** The pages whose pairs form the held-out sets. */
export function heldOutUrls(sites: Site[]): Set<string> {
  return new Set(sites.filter((s) => s.heldOut).map((s) => s.url));
}

export type LabelCounts = {
  pairs: number;
  identical: number;
  real: number;
  noise: number;
  unsure: number;
};

export function labelCounts(verdicts: PairVerdict[]): LabelCounts {
  const human = verdicts.filter((v) => v.labelSource === 'human');
  return {
    pairs: verdicts.length,
    identical: verdicts.length - human.length,
    real: human.filter((v) => v.label === 'real').length,
    noise: human.filter((v) => v.label === 'noise').length,
    unsure: human.filter((v) => v.label === 'unsure').length,
  };
}

/** Outcome of one pair, as the held-out charts and page tables show it. */
export const OUTCOMES = [
  'real, alerted',
  'real, missed',
  'noise, alerted',
  'noise, no alert',
  'identical',
  'unsure',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export function outcomeOf(v: PairVerdict): Outcome {
  if (v.labelSource === 'identical') return 'identical';
  if (v.label === 'unsure') return 'unsure';
  if (v.label === 'real') return v.alerted ? 'real, alerted' : 'real, missed';
  return v.alerted ? 'noise, alerted' : 'noise, no alert';
}

export type PageRow = { url: string; category: Category; counts: Record<Outcome, number> };

/** Per page, in sites.json order. */
export function pageRows(verdicts: PairVerdict[], sites: Site[]): PageRow[] {
  return sites
    .filter((s) => verdicts.some((v) => v.url === s.url))
    .map((s) => {
      const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<Outcome, number>;
      for (const v of verdicts.filter((x) => x.url === s.url)) counts[outcomeOf(v)]++;
      return { url: s.url, category: s.category, counts };
    });
}

/** A corpus case and what each rules version detected. */
export type CorpusCase = {
  name: string;
  expected: boolean;
  detected: Record<RulesVersion, boolean>;
};

export type CorpusScore = {
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number | null;
  recall: number | null;
};

export function corpusScore(cases: CorpusCase[], rules: RulesVersion): CorpusScore {
  const tp = cases.filter((c) => c.expected && c.detected[rules]).length;
  const fp = cases.filter((c) => !c.expected && c.detected[rules]).length;
  const fn = cases.filter((c) => c.expected && !c.detected[rules]).length;
  const tn = cases.length - tp - fp - fn;
  return {
    cases: cases.length,
    tp,
    fp,
    fn,
    tn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
  };
}

// ---------------------------------------------------------------- inputs

export type RunData = {
  runId: string;
  plan: PlanId;
  records: FetchRecord[];
  /** Detector verdicts per rules version; missing until `pnpm bench:detect` ran. */
  verdicts: Partial<Record<RulesVersion, PairVerdict[]>>;
};

export type AnalysisInput = {
  /** The day-6 run: fetch benchmark, held-out set 1 (now dev set 2). */
  day6: RunData;
  /** Held-out set 2, once it has been started. */
  heldout2: RunData | null;
  sites: Site[];
  corpus: CorpusCase[];
};

// ---------------------------------------------------------------- Markdown

const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const ms = (x: number | null) => (x === null ? 'n/a' : `${Math.round(x).toLocaleString('en')}`);
const int = (x: number | null) => (x === null ? 'n/a' : x.toLocaleString('en'));
const frac = (a: number, b: number) => `${a}/${b}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const num = (x: number) => String(Number(x.toFixed(2)));

function table(header: string[], align: ('l' | 'r')[], rows: string[][]): string {
  const sep = align.map((a) => (a === 'r' ? '---:' : '---'));
  return [header, sep, ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
}

/** "docs.python.org/3/library/json.html" from a URL, for tables. */
export function shortUrl(url: string): string {
  const u = new URL(url);
  const path = (u.pathname + u.search).replace(/\/$/, '');
  return u.hostname.replace(/^www\./, '') + path;
}

const pagewatch = (v: PairVerdict) => v.alerted;
const normalizationOnly = (v: PairVerdict) => v.normalizedChanged;
const scoredPairs = (vs: PairVerdict[]) => vs.filter((v) => v.label !== 'unsure').length;

type ScoreRow = { name: string; verdicts: PairVerdict[]; alertOf: (v: PairVerdict) => boolean };

function scoreTable(rows: ScoreRow[]): string {
  return table(
    [
      'Detector',
      'Scored pairs',
      'Precision',
      'Recall',
      'False alerts (FP / noise pairs)',
      'Missed',
    ],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    rows.map(({ name, verdicts, alertOf }) => {
      const s = score(verdicts, alertOf);
      return [
        name,
        String(scoredPairs(verdicts)),
        `${pct(s.precision)} (${frac(s.tp, s.tp + s.fp)})`,
        `${pct(s.recall)} (${frac(s.tp, s.tp + s.fn)})`,
        `${pct(s.falsePositiveRate)} (${frac(s.fp, s.fp + s.tn)})`,
        String(s.fn),
      ];
    }),
  );
}

function pagesTable(verdicts: PairVerdict[], sites: Site[]): string {
  return table(
    [
      'Held-out page',
      'Category',
      'Identical',
      'Real, alerted',
      'Real, missed',
      'Noise, alerted',
      'Noise, no alert',
      'Unsure',
    ],
    ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'],
    pageRows(verdicts, sites).map((p) => [
      shortUrl(p.url),
      CATEGORY_NAMES[p.category],
      String(p.counts.identical),
      String(p.counts['real, alerted']),
      String(p.counts['real, missed']),
      String(p.counts['noise, alerted']),
      String(p.counts['noise, no alert']),
      String(p.counts.unsure),
    ]),
  );
}

/** One column of the v1/v2 comparison. */
function comparisonColumn(vs: PairVerdict[] | undefined): string[] {
  if (!vs) return ['pending', 'pending', 'pending', 'pending', 'pending', 'pending'];
  const s = score(vs, pagewatch);
  const c = labelCounts(vs);
  return [
    `${c.pairs} (${c.identical} byte-identical)`,
    `${c.real} real / ${c.noise + c.identical} noise / ${c.unsure} unsure`,
    `${pct(s.precision)} (${frac(s.tp, s.tp + s.fp)})`,
    `${pct(s.recall)} (${frac(s.tp, s.tp + s.fn)})`,
    `${frac(s.fp, s.fp + s.tn)} (${pct(s.falsePositiveRate)})`,
    `${s.fp}/${c.noise} (${pct(c.noise ? s.fp / c.noise : null)})`,
  ];
}

const PENDING_HELDOUT2 =
  '_Pending: held-out set 2 is being collected (`pnpm bench:run status`). Its pairs are ' +
  'labelled blind with `pnpm bench:label` before `pnpm bench:detect` runs, and this block ' +
  'fills in with `pnpm analyze` after that._';

/** True once held-out set 2 has verdicts for both rules versions. */
export function heldout2Ready(input: AnalysisInput): boolean {
  return Boolean(input.heldout2?.verdicts.v1 && input.heldout2.verdicts.v2);
}

/**
 * Rules v1, v2 and v3 side by side on both held-out sets. v1 and v2 verdicts
 * are the frozen ones from `pnpm bench:detect`; v3 was replayed later on the
 * same stored snapshots and labels, so its rows are marked new.
 */
function rulesV3Table(input: AnalysisInput): string {
  const held = heldOutUrls(input.sites);
  const sets: [string, RunData | null, (v: PairVerdict) => boolean][] = [
    ['Set 1 (2026-12-05)', input.day6, (v) => held.has(v.url)],
    ['Set 2 (2026-12-07)', input.heldout2, () => true],
  ];
  const rows: string[][] = [];
  for (const [name, run, keep] of sets) {
    for (const rules of ['v1', 'v2', 'v3'] as const) {
      const vs = run?.verdicts[rules]?.filter(keep);
      const status = rules === 'v3' ? 'new' : 'frozen';
      if (!vs) {
        rows.push([name, rules, status, 'pending', 'pending', 'pending', 'pending']);
        continue;
      }
      const s = score(vs, pagewatch);
      rows.push([
        name,
        rules,
        status,
        String(scoredPairs(vs)),
        `${pct(s.precision)} (${frac(s.tp, s.tp + s.fp)})`,
        `${pct(s.recall)} (${frac(s.tp, s.tp + s.fn)})`,
        frac(s.fp, s.fp + s.tn),
      ]);
    }
  }
  return table(
    [
      'Held-out set',
      'Rules',
      'Numbers',
      'Scored pairs',
      'Precision',
      'Recall',
      'Noise pairs falsely alerted',
    ],
    ['l', 'l', 'l', 'r', 'r', 'r', 'r'],
    rows,
  );
}

/** Every generated section of REPORT.md, keyed by marker name. */
export function renderSections(input: AnalysisInput): Record<string, string> {
  const { day6, sites } = input;
  const held = heldOutUrls(sites);
  const d6v1 = day6.verdicts.v1 ?? [];
  const d6v2 = day6.verdicts.v2 ?? [];
  const set1v1 = d6v1.filter((v) => held.has(v.url));
  const set1v2 = d6v2.filter((v) => held.has(v.url));
  const otherV1 = d6v1.filter((v) => !held.has(v.url));
  const otherV2 = d6v2.filter((v) => !held.has(v.url));
  const ready = heldout2Ready(input);
  const set2v1 = input.heldout2?.verdicts.v1;
  const set2v2 = input.heldout2?.verdicts.v2;
  const changed = (vs: PairVerdict[]) => vs.filter((v) => v.labelSource === 'human');

  const s1 = score(set1v1, pagewatch);
  const c1 = labelCounts(set1v1);
  const s1dev = score(set1v2, pagewatch);
  const credits = creditStats(day6.records);
  const corpusV1 = corpusScore(input.corpus, 'v1');
  const corpusV2 = corpusScore(input.corpus, 'v2');
  const corpusV3 = corpusScore(input.corpus, 'v3');

  const sections: Record<string, string> = {};

  const v2Bullet = (() => {
    if (!ready || !set2v1 || !set2v2) {
      return (
        '- **Rules v2 on new snapshots (held-out set 2):** pending. The same 10 pages are being ' +
        'collected again (4 rounds about 6 hours apart), after rules v2 were frozen, and ' +
        'will be labelled blind before the detector runs. This tests v2 over time on the ' +
        'pages it was written from, not on unseen sites.'
      );
    }
    const s2 = score(set2v2, pagewatch);
    const s2v1 = score(set2v1, pagewatch);
    const c2 = labelCounts(set2v2);
    return (
      `- **Rules v2 on new snapshots of the same pages (held-out set 2, main v2 result):** on ${c2.pairs} new pairs ` +
      `labelled blind, Pagewatch with rules v2 had precision ${pct(s2.precision)} ` +
      `(${frac(s2.tp, s2.tp + s2.fp)}) and recall ${pct(s2.recall)} ` +
      `(${frac(s2.tp, s2.tp + s2.fn)}), with ${plural(s2.fp, 'false alert', 'false alerts')} ` +
      `out of ${s2.fp + s2.tn} noise pairs. Rules v1 on the same pairs: precision ` +
      `${pct(s2v1.precision)}, recall ${pct(s2v1.recall)}, ${plural(s2v1.fp, 'false alert', 'false alerts')}. ` +
      'These are the pages whose noise v2 was written from, so this shows v2 holding up over ' +
      'time on them, not on unseen sites.'
    );
  })();

  sections.tldr = [
    `- **Rules v1 on held-out set 1 (the first result):** on ${c1.pairs} consecutive snapshot ` +
      `pairs from ${held.size} pages, labelled blind before the detector ran, Pagewatch ` +
      `alerted on ${frac(s1.tp, s1.tp + s1.fn)} real changes (recall ${pct(s1.recall)}) with ` +
      `precision ${pct(s1.precision)}: ${plural(s1.fp, 'false alert', 'false alerts')} out of ` +
      `${s1.fp + s1.tn} noise pairs. The noise rules did not generalize to these pages.`,
    v2Bullet,
    `- **Rules v2 were built from held-out set 1**, which is therefore now a development ` +
      `set ("dev set 2"). On it, v2 has ${plural(s1dev.fp, 'false alert', 'false alerts')} ` +
      `instead of ${s1.fp}, with recall ${pct(s1dev.recall)}; that shows the rules do what ` +
      'they were written for, not that they generalize.',
    `- **Fetching:** ${credits.fetches - credits.errors}/${credits.fetches} day-6 fetches ` +
      `succeeded and the key phrase was found in ` +
      `${day6.records.filter((r) => r.ok && r.keyPhraseFound).length} of them, across docs, ` +
      `SPAs, shops and news (${sites.length} pages), at ` +
      `${credits.perFetch === null ? 'n/a' : plural(Number(num(credits.perFetch)), 'credit', 'credits')} per fetch.`,
  ].join('\n');

  sections.fetch = table(
    [
      'Category',
      'Pages',
      'Fetches',
      'Succeeded',
      'Key phrase found',
      'p50 latency (ms)',
      'p95 latency (ms)',
      'Median Markdown (chars)',
    ],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
    categoryStats(day6.records).map((c) => [
      CATEGORY_NAMES[c.category],
      String(c.pages),
      String(c.fetches),
      `${pct(c.fetches ? c.ok / c.fetches : null)} (${frac(c.ok, c.fetches)})`,
      `${pct(c.ok ? c.phraseFound / c.ok : null)} (${frac(c.phraseFound, c.ok)})`,
      ms(c.p50),
      ms(c.p95),
      int(c.medianChars),
    ]),
  );

  const creditRow = (name: string, records: FetchRecord[], cap: number) => {
    const c = creditStats(records);
    return [
      name,
      String(c.fetches),
      String(c.errors),
      `${c.credits} / ${cap}`,
      c.perFetch === null ? 'n/a' : num(c.perFetch),
      int(c.balanceBefore),
      int(c.balanceAfter),
    ];
  };
  sections.credits = table(
    [
      'Run',
      'Fetches',
      'Failed',
      'Credits used / cap',
      'Per fetch',
      'Balance before',
      'Balance after',
    ],
    ['l', 'r', 'r', 'r', 'r', 'r', 'r'],
    [
      creditRow(`${day6.runId} (day 6)`, day6.records, PLANS.day6.creditCap),
      ...(input.heldout2
        ? [
            creditRow(
              `${input.heldout2.runId} (held-out set 2)`,
              input.heldout2.records,
              PLANS.heldout2.creditCap,
            ),
          ]
        : []),
    ],
  );

  const labelRow = (name: string, c: LabelCounts) => [
    name,
    String(c.pairs),
    String(c.identical),
    String(c.real),
    String(c.noise),
    String(c.unsure),
  ];
  sections.labels = table(
    ['Pairs', 'Total', 'Byte-identical', 'Real change', 'Noise', 'Unsure'],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    [
      labelRow(`Held-out set 1 / dev set 2 (${held.size} pages)`, labelCounts(set1v1)),
      labelRow(
        `Other day-6 pages (${new Set(otherV1.map((v) => v.url)).size})`,
        labelCounts(otherV1),
      ),
      ...(set2v2 ? [labelRow(`Held-out set 2 (${held.size} pages)`, labelCounts(set2v2))] : []),
    ],
  );

  sections.comparison = table(
    [
      '',
      'v1 result: held-out set 1, rules v1',
      'v2 result: held-out set 2, rules v2',
      'Held-out set 2, rules v1 (same pairs)',
    ],
    ['l', 'r', 'r', 'r'],
    [
      'Pairs',
      'Labels',
      'Precision',
      'Recall',
      'False alerts / noise pairs',
      'False alerts / changed noise pairs',
    ].map((metric, i) => [
      metric,
      comparisonColumn(set1v1)[i]!,
      comparisonColumn(ready ? set2v2 : undefined)[i]!,
      comparisonColumn(ready ? set2v1 : undefined)[i]!,
    ]),
  );

  sections['v1-result'] = scoreTable([
    { name: 'Normalization only (v1)', verdicts: set1v1, alertOf: normalizationOnly },
    { name: 'Pagewatch (v1)', verdicts: set1v1, alertOf: pagewatch },
  ]);
  sections['v1-changed'] = scoreTable([
    { name: 'Normalization only (v1)', verdicts: changed(set1v1), alertOf: normalizationOnly },
    { name: 'Pagewatch (v1)', verdicts: changed(set1v1), alertOf: pagewatch },
  ]);
  sections['v1-pages'] = pagesTable(set1v1, sites);

  sections.devset2 = scoreTable([
    { name: 'Pagewatch, rules v1', verdicts: set1v1, alertOf: pagewatch },
    { name: 'Pagewatch, rules v2', verdicts: set1v2, alertOf: pagewatch },
    {
      name: 'Pagewatch, rules v1 (changed pairs only)',
      verdicts: changed(set1v1),
      alertOf: pagewatch,
    },
    {
      name: 'Pagewatch, rules v2 (changed pairs only)',
      verdicts: changed(set1v2),
      alertOf: pagewatch,
    },
  ]);

  sections.heldout2 =
    ready && set2v1 && set2v2
      ? [
          scoreTable([
            { name: 'Normalization only (v1)', verdicts: set2v1, alertOf: normalizationOnly },
            { name: 'Pagewatch (v1)', verdicts: set2v1, alertOf: pagewatch },
            { name: 'Normalization only (v2)', verdicts: set2v2, alertOf: normalizationOnly },
            { name: 'Pagewatch (v2)', verdicts: set2v2, alertOf: pagewatch },
          ]),
          '',
          '**Counting only the pairs whose bytes changed:**',
          '',
          scoreTable([
            { name: 'Pagewatch (v1)', verdicts: changed(set2v1), alertOf: pagewatch },
            { name: 'Pagewatch (v2)', verdicts: changed(set2v2), alertOf: pagewatch },
          ]),
          '',
          '![Held-out set 2 pairs per page with rules v2](img/heldout2-pairs.svg)',
          '',
          pagesTable(set2v2, sites),
        ].join('\n')
      : PENDING_HELDOUT2;

  sections.other = scoreTable([
    { name: 'Pagewatch, rules v1', verdicts: otherV1, alertOf: pagewatch },
    { name: 'Pagewatch, rules v2', verdicts: otherV2, alertOf: pagewatch },
  ]);

  const unsure: { set: string; v1: PairVerdict; v2: PairVerdict | undefined }[] = [];
  for (const v of d6v1.filter((x) => x.label === 'unsure')) {
    unsure.push({
      set: held.has(v.url) ? 'held-out 1 / dev 2' : 'other day-6',
      v1: v,
      v2: d6v2.find((x) => x.id === v.id),
    });
  }
  for (const v of (set2v1 ?? []).filter((x) => x.label === 'unsure')) {
    unsure.push({ set: 'held-out 2', v1: v, v2: set2v2?.find((x) => x.id === v.id) });
  }
  const verdictText = (v: PairVerdict | undefined) =>
    !v
      ? 'n/a'
      : v.alerted
        ? `alerted (${v.changedBlocks - v.suppressedBlocks} block(s))`
        : 'no alert';
  sections.unsure = unsure.length
    ? table(
        ['Pair', 'Set', 'Pagewatch, rules v1', 'Pagewatch, rules v2'],
        ['l', 'l', 'l', 'l'],
        unsure.map(({ set, v1, v2 }) => [
          `${shortUrl(v1.url)} ${v1.id.slice(v1.url.length + 1).replace('->', '→')}`,
          set,
          verdictText(v1),
          verdictText(v2),
        ]),
      ) +
      (ready || !input.heldout2
        ? ''
        : '\n\n_Held-out set 2 pairs marked unsure will be added here after its labelling._')
    : '_No pairs were labelled unsure._';

  const corpusRow = (name: string, c: CorpusScore) => [
    name,
    String(c.cases),
    String(c.tp + c.fn),
    String(c.fp + c.tn),
    `${pct(c.precision)} (${frac(c.tp, c.tp + c.fp)})`,
    `${pct(c.recall)} (${frac(c.tp, c.tp + c.fn)})`,
  ];
  sections.corpus = table(
    ['Rules', 'Cases', 'Real changes', 'Noise', 'Precision', 'Recall'],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    [corpusRow('v1', corpusV1), corpusRow('v2', corpusV2), corpusRow('v3', corpusV3)],
  );

  sections['rules-v3'] = rulesV3Table(input);

  return sections;
}

export class MissingMarker extends Error {
  constructor(name: string) {
    super(`REPORT.md has no <!-- analyze:${name} --> ... <!-- /analyze:${name} --> block.`);
    this.name = 'MissingMarker';
  }
}

/** Replace each generated block in the report. Every section must have a marker. */
export function fillReport(report: string, sections: Record<string, string>): string {
  let out = report;
  for (const [name, body] of Object.entries(sections)) {
    const re = new RegExp(`(<!-- analyze:${name} -->)[\\s\\S]*?(<!-- /analyze:${name} -->)`);
    if (!re.test(out)) throw new MissingMarker(name);
    out = out.replace(re, (_m, open: string, close: string) => `${open}\n\n${body}\n\n${close}`);
  }
  return out;
}
