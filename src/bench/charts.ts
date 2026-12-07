/**
 * The report's two charts as static SVG (GitHub shows them through <img>, so
 * there is no hover layer; every value is also in a table in REPORT.md).
 *
 * Colours are the validated reference palette (light and dark steps, checked
 * with the dataviz validator for colour-blind separation). Text uses text
 * colours, never series colours. Dark mode is chosen by `prefers-color-scheme`.
 */
import { CATEGORIES, type Site } from './sites.js';
import type { PairVerdict } from './detect.js';
import type { FetchRecord } from './run.js';
import { heldOutUrls, OUTCOMES, pageRows, percentile, shortUrl, type Outcome } from './analyze.js';

const STYLE = `
  .bg { fill: #ffffff; }
  .t1 { fill: #191919; } .t2 { fill: #666666; }
  .grid { stroke: #e6e6e6; } .axis { stroke: #bdbdbd; }
  .ring { stroke: #ffffff; }
  .s1 { fill: #257de0; } .s2 { fill: #f47230; } .s3 { fill: #00b894; }
  .s4 { fill: #f2a600; } .s5 { fill: #ee7fac; } .n { fill: #c8c8c8; }
  .tick { stroke: #191919; }
  @media (prefers-color-scheme: dark) {
    .bg { fill: #191919; }
    .t1 { fill: #efefef; } .t2 { fill: #9c9c9c; }
    .grid { stroke: #2e2e2e; } .axis { stroke: #555555; }
    .ring { stroke: #191919; }
    .s1 { fill: #338ced; } .s2 { fill: #e76624; } .s3 { fill: #00a888; }
    .s4 { fill: #d28e05; } .s5 { fill: #e24d8b; } .n { fill: #4a4a4a; }
    .tick { stroke: #efefef; }
  }
  text { font-family: -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
`;

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function svg(width: number, height: number, title: string, desc: string, body: string[]): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${esc(title)}</title>`,
    `<desc id="desc">${esc(desc)}</desc>`,
    `<style>${STYLE}</style>`,
    `<rect class="bg" width="${width}" height="${height}" rx="8"/>`,
    ...body,
    '</svg>',
    '',
  ].join('\n');
}

const r1 = (x: number) => Math.round(x * 10) / 10;

const CATEGORY_LABEL: Record<Site['category'], string> = {
  docs: 'Docs',
  spa: 'SPAs',
  ecommerce: 'E-commerce',
  news: 'News / blogs',
};

/** Every fetch's latency as a dot, one row per category, with the median marked. */
export function latencyChart(records: FetchRecord[]): string {
  const W = 760;
  const left = 130;
  const right = 40;
  const top = 64;
  const rowH = 64;
  const H = top + rowH * CATEGORIES.length + 44;
  const ok = records.filter((r) => r.latencyMs !== null);
  const max = Math.max(1000, ...ok.map((r) => r.latencyMs!));
  const step = max > 8000 ? 2000 : 1000;
  const xMax = Math.ceil(max / step) * step;
  const x = (v: number) => left + (v / xMax) * (W - left - right);
  const body: string[] = [
    `<text class="t1" x="24" y="32" font-size="16" font-weight="600">Latency per fetch, by category</text>`,
    `<text class="t2" x="24" y="50" font-size="12">One dot per fetch (n = ${ok.length}); the vertical line marks each category's median (p50).</text>`,
  ];
  for (let v = 0; v <= xMax; v += step) {
    body.push(
      `<line class="grid" x1="${r1(x(v))}" x2="${r1(x(v))}" y1="${top}" y2="${top + rowH * CATEGORIES.length}" stroke-width="1"/>`,
      `<text class="t2" x="${r1(x(v))}" y="${top + rowH * CATEGORIES.length + 18}" font-size="11" text-anchor="middle">${(v / 1000).toLocaleString('en')} s</text>`,
    );
  }
  CATEGORIES.forEach((cat, i) => {
    const cy = top + rowH * i + rowH / 2;
    const vals = ok.filter((r) => r.category === cat).map((r) => r.latencyMs!);
    body.push(
      `<text class="t1" x="24" y="${cy + 4}" font-size="13">${CATEGORY_LABEL[cat]}</text>`,
      `<text class="t2" x="24" y="${cy + 19}" font-size="11">n = ${vals.length}</text>`,
    );
    // Small deterministic vertical jitter so overlapping dots stay countable.
    vals.forEach((v, j) => {
      const dy = ((j % 5) - 2) * 4;
      body.push(
        `<circle class="s1 ring" cx="${r1(x(v))}" cy="${cy + dy}" r="4" stroke-width="2" fill-opacity="0.85"><title>${esc(`${CATEGORY_LABEL[cat]}: ${v.toLocaleString('en')} ms`)}</title></circle>`,
      );
    });
    const p50 = percentile(vals, 50);
    if (p50 !== null) {
      body.push(
        `<line class="tick" x1="${r1(x(p50))}" x2="${r1(x(p50))}" y1="${cy - 14}" y2="${cy + 14}" stroke-width="2" stroke-linecap="round"/>`,
        // Above the dots (jitter reaches cy - 12), so the label never sits on a mark.
        `<text class="t1" x="${r1(x(p50))}" y="${cy - 19}" font-size="11" text-anchor="middle">p50 ${p50.toLocaleString('en')} ms</text>`,
      );
    }
  });
  body.push(
    `<text class="t2" x="${W - right}" y="${H - 8}" font-size="11" text-anchor="end">Context.dev scrape latency as measured by the client, 2026-12-05 to 2026-12-07</text>`,
  );
  return svg(
    W,
    H,
    'Latency per fetch, by category',
    `Dot strip of ${ok.length} fetch latencies in four categories, with the median of each marked.`,
    body,
  );
}

/** Colour class per outcome; fixed, so an outcome keeps its colour in every chart. */
const OUTCOME_CLASS: Record<Outcome, string> = {
  'real, alerted': 's1',
  'noise, alerted': 's2',
  'noise, no alert': 's3',
  unsure: 's4',
  'real, missed': 's5',
  identical: 'n',
};

/**
 * Stacking and legend order: the palette's own slot order (1-5, then the
 * neutral), which is the order the colour-blind separation check passed on.
 */
const STACK: Outcome[] = [
  'real, alerted',
  'noise, alerted',
  'noise, no alert',
  'unsure',
  'real, missed',
  'identical',
];

const OUTCOME_LABEL: Record<Outcome, string> = {
  'real, alerted': 'Real change, alerted',
  'real, missed': 'Real change, missed',
  'noise, alerted': 'Noise, alerted (false alert)',
  'noise, no alert': 'Noise, no alert',
  identical: 'Byte-identical',
  unsure: 'Unsure (not scored)',
};

/** One stacked bar per held-out page: what happened to each of its pairs. */
export function heldOutChart(verdicts: PairVerdict[], sites: Site[]): string {
  const held = heldOutUrls(sites);
  const rows = pageRows(
    verdicts.filter((v) => held.has(v.url)),
    sites,
  );
  const present = STACK.filter((o) => rows.some((r) => r.counts[o] > 0));
  const W = 760;
  const left = 250;
  const right = 24;
  // Legend above the plot, wrapping to a new line when an entry would overflow.
  const legend: { o: Outcome; x: number; y: number }[] = [];
  let lx = 24;
  let ly = 64;
  for (const o of present) {
    const w = 17 + OUTCOME_LABEL[o].length * 6.6;
    if (lx > 24 && lx + w > W - right) {
      lx = 24;
      ly += 20;
    }
    legend.push({ o, x: lx, y: ly });
    lx += w + 18;
  }
  const top = ly + 28;
  const rowH = 30;
  const barH = 18;
  const H = top + rowH * rows.length + 40;
  const maxPairs = Math.max(1, ...rows.map((r) => OUTCOMES.reduce((n, o) => n + r.counts[o], 0)));
  const unit = (W - left - right) / maxPairs;
  const gap = 2;

  const body: string[] = [
    `<text class="t1" x="24" y="32" font-size="16" font-weight="600">Held-out pairs: what Pagewatch did with each</text>`,
    `<text class="t2" x="24" y="50" font-size="12">${rows.length} pages, ${maxPairs} consecutive snapshot pairs each, labelled by a person before the detector ran.</text>`,
  ];
  for (const { o, x, y } of legend) {
    body.push(
      `<rect class="${OUTCOME_CLASS[o]}" x="${r1(x)}" y="${y}" width="12" height="12" rx="3"/>`,
      `<text class="t1" x="${r1(x + 17)}" y="${y + 10}" font-size="12">${esc(OUTCOME_LABEL[o])}</text>`,
    );
  }
  rows.forEach((row, i) => {
    const y = top + rowH * i;
    body.push(
      `<text class="t1" x="24" y="${y + barH / 2 + 4}" font-size="12">${esc(shortUrl(row.url))}</text>`,
    );
    let x = left;
    for (const o of STACK) {
      const n = row.counts[o];
      if (!n) continue;
      const w = n * unit - gap;
      body.push(
        `<rect class="${OUTCOME_CLASS[o]}" x="${r1(x)}" y="${y}" width="${r1(w)}" height="${barH}" rx="4"><title>${esc(`${shortUrl(row.url)}: ${n} × ${OUTCOME_LABEL[o]}`)}</title></rect>`,
      );
      x += n * unit;
    }
  });
  for (let k = 0; k <= maxPairs; k++) {
    body.push(
      `<text class="t2" x="${r1(left + k * unit - (k === 0 ? 0 : gap / 2))}" y="${top + rowH * rows.length + 10}" font-size="11" text-anchor="middle">${k}</text>`,
    );
  }
  body.push(
    `<text class="t2" x="${W - right}" y="${H - 8}" font-size="11" text-anchor="end">Pairs per page. Counts are in the per-page table in REPORT.md.</text>`,
  );
  return svg(
    W,
    H,
    'Held-out pairs: what Pagewatch did with each',
    `Stacked bars for ${rows.length} held-out pages showing, per snapshot pair, whether it was a real change or noise and whether Pagewatch alerted.`,
    body,
  );
}
