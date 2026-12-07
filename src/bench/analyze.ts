/**
 * `pnpm analyze`: every number in docs/REPORT.md, computed from committed
 * files only (no API calls, no database):
 *
 * - bench/results/<run>.json         fetch measurements (rounds A-F)
 * - bench/results/<run>-detect.json  detector verdicts per labelled pair
 *                                    (from `pnpm bench:detect`)
 * - bench/sites.json                 categories and which pages are held out
 * - test/corpus/                     the day-3 development corpus
 *
 * The tables are written into REPORT.md between `<!-- analyze:NAME -->` and
 * `<!-- /analyze:NAME -->` markers, so the report can't drift from the data.
 */
import { CATEGORIES, type Site } from './sites.js';
import { score, type PairVerdict, type Score } from './detect.js';
import { creditsSpent, type FetchRecord } from './run.js';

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

/** The pages whose pairs form the held-out set. */
export function heldOutUrls(sites: Site[]): Set<string> {
  return new Set(sites.filter((s) => s.heldOut).map((s) => s.url));
}

export type ScoreRow = { name: string; n: number; score: Score };

/** Normalization only vs Pagewatch (normalization + churn suppression). */
export function scoreRows(verdicts: PairVerdict[]): ScoreRow[] {
  const n = verdicts.filter((v) => v.label !== 'unsure').length;
  return [
    { name: 'Normalization only', n, score: score(verdicts, (v) => v.normalizedChanged) },
    { name: 'Pagewatch (normalization + churn)', n, score: score(verdicts, (v) => v.alerted) },
  ];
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

/** Outcome of one pair, as the held-out chart and page table show it. */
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

export type CorpusCase = { name: string; expected: boolean; detected: boolean };

export function corpusScore(cases: CorpusCase[]): {
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number | null;
  recall: number | null;
} {
  const tp = cases.filter((c) => c.expected && c.detected).length;
  const fp = cases.filter((c) => !c.expected && c.detected).length;
  const fn = cases.filter((c) => c.expected && !c.detected).length;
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
    rows.map(({ name, n, score: s }) => [
      name,
      String(n),
      `${pct(s.precision)} (${frac(s.tp, s.tp + s.fp)})`,
      `${pct(s.recall)} (${frac(s.tp, s.tp + s.fn)})`,
      `${pct(s.falsePositiveRate)} (${frac(s.fp, s.fp + s.tn)})`,
      String(s.fn),
    ]),
  );
}

export type AnalysisInput = {
  records: FetchRecord[];
  verdicts: PairVerdict[];
  sites: Site[];
  corpus: CorpusCase[];
};

/** Every generated section of REPORT.md, keyed by marker name. */
export function renderSections(input: AnalysisInput): Record<string, string> {
  const { records, verdicts, sites } = input;
  const held = heldOutUrls(sites);
  const heldV = verdicts.filter((v) => held.has(v.url));
  const otherV = verdicts.filter((v) => !held.has(v.url));
  const heldChanged = heldV.filter((v) => v.labelSource === 'human');
  const counts = (vs: PairVerdict[]) => labelCounts(vs);
  const credits = creditStats(records);
  const corpus = corpusScore(input.corpus);
  const hRows = scoreRows(heldV);
  const pw = hRows[1]!.score;

  const sections: Record<string, string> = {};

  const hc = counts(heldV);
  sections.tldr = [
    `- **Held-out change detection (main result):** on ${hc.pairs} consecutive snapshot pairs ` +
      `from ${held.size} pages, labelled blind by a person before the detector ran, ` +
      `Pagewatch alerted on ${frac(pw.tp, pw.tp + pw.fn)} real changes ` +
      `(recall ${pct(pw.recall)}) with precision ${pct(pw.precision)}: ` +
      `${plural(pw.fp, 'false alert', 'false alerts')} out of ${pw.fp + pw.tn} noise pairs. ` +
      `${plural(hc.unsure, 'pair', 'pairs')} labelled "unsure" ${hc.unsure === 1 ? 'is' : 'are'} not scored.`,
    `- **Where the noise came from:** ${hc.identical} of the ${hc.pairs} held-out pairs were ` +
      `byte-identical. Of the ${hc.noise} that changed but were labelled noise, normalization ` +
      `alone flagged ${scoreRows(heldChanged)[0]!.score.fp} and churn suppression removed ` +
      `${scoreRows(heldChanged)[0]!.score.fp - scoreRows(heldChanged)[1]!.score.fp}. ` +
      'What the remaining noise was is in "What made change detection hard" below.',
    `- **Fetching:** ${credits.fetches - credits.errors}/${credits.fetches} fetches succeeded ` +
      `and the key phrase was found in ${records.filter((r) => r.ok && r.keyPhraseFound).length} ` +
      `of them, across docs, SPAs, shops and news (${sites.length} pages). Each fetch cost ` +
      `${credits.perFetch === null ? 'n/a' : plural(Number(num(credits.perFetch)), 'credit', 'credits')}; ` +
      `the run used ${credits.credits}.`,
    `- **Development corpus (context only):** ${corpus.cases} hand-written cases, precision ` +
      `${pct(corpus.precision)} and recall ${pct(corpus.recall)}. The rules were tuned on ` +
      'these, so they are not evidence that the rules generalize; the held-out numbers are.',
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
    categoryStats(records).map((c) => [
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

  sections.credits = table(
    ['Fetches', 'Failed', 'Credits used', 'Credits per fetch', 'Balance before', 'Balance after'],
    ['r', 'r', 'r', 'r', 'r', 'r'],
    [
      [
        String(credits.fetches),
        String(credits.errors),
        String(credits.credits),
        credits.perFetch === null ? 'n/a' : num(credits.perFetch),
        int(credits.balanceBefore),
        int(credits.balanceAfter),
      ],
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
      labelRow(`Held-out (${held.size} pages)`, counts(heldV)),
      labelRow(`Other pages (${new Set(otherV.map((v) => v.url)).size})`, counts(otherV)),
      labelRow('All', counts(verdicts)),
    ],
  );

  sections.heldout = scoreTable(hRows);
  sections['heldout-changed'] = scoreTable(scoreRows(heldChanged));
  sections.other = scoreTable(scoreRows(otherV));
  sections.all = scoreTable(scoreRows(verdicts));

  sections.pages = table(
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
    pageRows(heldV, sites).map((p) => [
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

  const unsure = verdicts.filter((v) => v.label === 'unsure');
  sections.unsure = unsure.length
    ? table(
        ['Pair', 'Set', 'Normalization only', 'Pagewatch'],
        ['l', 'l', 'l', 'l'],
        unsure.map((v) => [
          `${shortUrl(v.url)} ${v.id.slice(v.url.length + 1).replace('->', '→')}`,
          held.has(v.url) ? 'held-out' : 'other',
          v.normalizedChanged ? 'changed' : 'unchanged',
          v.alerted ? `alerted (${v.changedBlocks - v.suppressedBlocks} block(s))` : 'no alert',
        ]),
      )
    : '_No pairs were labelled unsure._';

  sections.corpus = table(
    ['Cases', 'Real changes', 'Noise', 'Precision', 'Recall'],
    ['r', 'r', 'r', 'r', 'r'],
    [
      [
        String(corpus.cases),
        String(corpus.tp + corpus.fn),
        String(corpus.fp + corpus.tn),
        `${pct(corpus.precision)} (${frac(corpus.tp, corpus.tp + corpus.fp)})`,
        `${pct(corpus.recall)} (${frac(corpus.tp, corpus.tp + corpus.fn)})`,
      ],
    ],
  );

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
