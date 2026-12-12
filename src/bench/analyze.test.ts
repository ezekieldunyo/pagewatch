import { describe, expect, it } from 'vitest';
import {
  categoryStats,
  corpusScore,
  creditStats,
  fillReport,
  labelCounts,
  MissingMarker,
  outcomeOf,
  pageRows,
  percentile,
  heldout2Ready,
  renderSections,
  shortUrl,
  type AnalysisInput,
} from './analyze.js';
import { heldOutChart, latencyChart } from './charts.js';
import type { PairVerdict } from './detect.js';
import type { FetchRecord } from './run.js';
import type { Site } from './sites.js';

const sites: Site[] = [
  { category: 'docs', url: 'https://docs.example/a', keyPhrase: 'a', heldOut: true },
  { category: 'news', url: 'https://news.example/', keyPhrase: 'b', heldOut: false },
];

function rec(over: Partial<FetchRecord>): FetchRecord {
  return {
    round: 'A',
    at: '2026-12-05T00:00:00.000Z',
    category: 'docs',
    url: 'https://docs.example/a',
    ok: true,
    errorType: null,
    errorMessage: null,
    httpStatus: 200,
    latencyMs: 1000,
    markdownChars: 500,
    rawHash: 'h',
    keyPhraseFound: true,
    creditsUsed: 1,
    creditsRemaining: 99,
    snapshotFile: 'f.md',
    ...over,
  };
}

function verdict(over: Partial<PairVerdict>): PairVerdict {
  return {
    id: 'https://docs.example/a#A->B',
    url: 'https://docs.example/a',
    category: 'docs',
    label: 'noise',
    labelSource: 'human',
    normalizedChanged: true,
    changedBlocks: 1,
    suppressedBlocks: 0,
    alerted: true,
    summary: 's',
    ...over,
  };
}

describe('percentile (nearest rank)', () => {
  it('takes the value at rank ceil(p * n)', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 95)).toBe(4);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNull();
  });
});

describe('categoryStats', () => {
  it('counts pages, successes and phrases; failed fetches have no size', () => {
    const stats = categoryStats([
      rec({ latencyMs: 100 }),
      rec({ latencyMs: 300, keyPhraseFound: false }),
      rec({ ok: false, latencyMs: 200, markdownChars: null, keyPhraseFound: false }),
    ]);
    const docs = stats.find((s) => s.category === 'docs')!;
    expect(docs).toMatchObject({ pages: 1, fetches: 3, ok: 2, phraseFound: 1, p50: 200 });
    expect(docs.medianChars).toBe(500);
    expect(stats.find((s) => s.category === 'spa')).toMatchObject({ fetches: 0, p50: null });
  });
});

describe('creditStats', () => {
  it('reads the balance before the first fetch and after the last, in time order', () => {
    const c = creditStats([
      rec({ at: '2026-12-05T00:00:02.000Z', creditsRemaining: 98 }),
      rec({ at: '2026-12-05T00:00:01.000Z', creditsRemaining: 99 }),
      rec({ at: '2026-12-05T00:00:03.000Z', ok: false, creditsRemaining: null }),
    ]);
    expect(c).toEqual({
      fetches: 3,
      credits: 3,
      perFetch: 1,
      balanceBefore: 100,
      balanceAfter: 98,
      errors: 1,
    });
  });
});

describe('scoring', () => {
  const vs = [
    verdict({ label: 'real' }),
    verdict({ label: 'noise' }),
    verdict({ label: 'noise', alerted: false, suppressedBlocks: 1 }),
    verdict({ label: 'noise', labelSource: 'identical', normalizedChanged: false, alerted: false }),
    verdict({ label: 'unsure' }),
  ];

  it('counts labels, with identical pairs separate from human noise', () => {
    expect(labelCounts(vs)).toEqual({ pairs: 5, identical: 1, real: 1, noise: 2, unsure: 1 });
  });

  it('gives each pair one outcome', () => {
    expect(vs.map(outcomeOf)).toEqual([
      'real, alerted',
      'noise, alerted',
      'noise, no alert',
      'identical',
      'unsure',
    ]);
    expect(outcomeOf(verdict({ label: 'real', alerted: false }))).toBe('real, missed');
  });

  it('groups outcomes per page in sites.json order', () => {
    const rows = pageRows(vs, sites);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.counts).toMatchObject({ 'real, alerted': 1, identical: 1, unsure: 1 });
  });
});

describe('corpusScore', () => {
  it('computes precision and recall over the cases', () => {
    expect(
      corpusScore(
        [
          { name: 'a', expected: true, detected: { v1: true, v2: true, v3: true } },
          { name: 'b', expected: false, detected: { v1: true, v2: false, v3: false } },
          { name: 'c', expected: true, detected: { v1: false, v2: true, v3: true } },
          { name: 'd', expected: false, detected: { v1: false, v2: false, v3: false } },
        ],
        'v1',
      ),
    ).toEqual({ cases: 4, tp: 1, fp: 1, fn: 1, tn: 1, precision: 0.5, recall: 0.5 });
  });

  it('scores each rules version separately', () => {
    expect(
      corpusScore(
        [{ name: 'b', expected: false, detected: { v1: true, v2: false, v3: false } }],
        'v2',
      ),
    ).toMatchObject({ fp: 0, tn: 1 });
  });
});

describe('renderSections', () => {
  const held = verdict({ label: 'real' });
  const heldNoise = verdict({ id: 'https://docs.example/a#B->C', label: 'noise' });
  const other = verdict({
    id: 'https://news.example/#A->B',
    url: 'https://news.example/',
    category: 'news',
    label: 'unsure',
  });
  const day6 = {
    runId: '2026-12-05',
    plan: 'day6' as const,
    records: [rec({}), rec({ url: 'https://news.example/', category: 'news' })],
    verdicts: {
      v1: [held, heldNoise, other],
      v2: [held, { ...heldNoise, alerted: false }, other],
    },
  };
  const base: AnalysisInput = {
    day6,
    heldout2: null,
    sites,
    corpus: [{ name: 'a', expected: true, detected: { v1: true, v2: true, v3: true } }],
  };

  it('puts the v1 held-out score in the TL;DR and v2 on held-out set 1 as a dev-set result', () => {
    const sections = renderSections(base);
    expect(sections.tldr).toContain('1/1 real changes (recall 100.0%)');
    expect(sections.tldr).toContain('1 false alert out of 1 noise pairs');
    expect(sections.tldr).toContain('now a development set');
    expect(sections.tldr).toContain('held-out set 2):** pending');
    expect(sections.tldr).toContain('not on unseen sites');
    expect(sections['v1-result']).toContain('| Pagewatch (v1) | 2 |');
    expect(sections.devset2).toContain('| Pagewatch, rules v2 | 2 | 100.0% (1/1)');
    expect(sections.unsure).toContain('news.example A→B | other day-6');
  });

  it('keeps held-out set 2 pending until both rules versions have run on it', () => {
    const started = {
      ...base,
      heldout2: {
        ...day6,
        runId: '2026-12-07',
        plan: 'heldout2' as const,
        verdicts: { v1: [held] },
      },
    };
    expect(heldout2Ready(started)).toBe(false);
    const sections = renderSections(started);
    expect(sections.heldout2).toMatch(/^_Pending/);
    expect(sections.comparison).toContain('pending');
    expect(sections.credits).toContain('2026-12-07 (held-out set 2)');
  });

  it('shows v1 and v2 as frozen and v3 as new, pending until v3 has run', () => {
    const before = renderSections(base)['rules-v3']!;
    expect(before).toContain(
      '| Set 1 (2026-12-05) | v1 | frozen | 2 | 50.0% (1/2) | 100.0% (1/1) | 1/1 |',
    );
    expect(before).toMatch(/\| Set 1 \(2026-12-05\) \| v3 +\| new +\| pending/);
    expect(before).toMatch(/\| Set 2 \(2026-12-07\) \| v2 +\| frozen +\| pending/);

    const after = renderSections({
      ...base,
      day6: { ...day6, verdicts: { ...day6.verdicts, v3: day6.verdicts.v2 } },
    })['rules-v3']!;
    expect(after).toMatch(/\| Set 1 \(2026-12-05\) \| v3 +\| new +\| 2 +\| 100\.0% \(1\/1\)/);
  });

  it('fills the v2 column once held-out set 2 is detected', () => {
    const done = {
      ...base,
      heldout2: {
        ...day6,
        runId: '2026-12-07',
        plan: 'heldout2' as const,
        verdicts: { v1: [held, heldNoise], v2: [held, { ...heldNoise, alerted: false }] },
      },
    };
    const sections = renderSections(done);
    expect(sections.tldr).toContain('main v2 result');
    expect(sections.comparison).not.toContain('pending');
    expect(sections.heldout2).toContain('img/heldout2-pairs.svg');
  });

  it('renders Markdown tables', () => {
    const sections = renderSections(base);
    for (const name of [
      'fetch',
      'credits',
      'labels',
      'comparison',
      'v1-result',
      'v1-pages',
      'devset2',
      'corpus',
    ]) {
      expect(sections[name]!.split('\n')[1]).toMatch(/^\| (---:?|---) \|/);
    }
  });
});

describe('fillReport', () => {
  it('replaces only the content between markers, and fails on a missing marker', () => {
    const report = 'a\n<!-- analyze:x -->\nold\n<!-- /analyze:x -->\nb';
    expect(fillReport(report, { x: 'new' })).toBe(
      'a\n<!-- analyze:x -->\n\nnew\n\n<!-- /analyze:x -->\nb',
    );
    expect(() => fillReport(report, { y: 'new' })).toThrow(MissingMarker);
  });

  it('does not treat $ in the content as a replacement pattern', () => {
    const report = '<!-- analyze:x -->\n<!-- /analyze:x -->';
    expect(fillReport(report, { x: '[$] costs $1' })).toContain('[$] costs $1');
  });
});

describe('charts', () => {
  it('escapes page text and gives the SVG an accessible title', () => {
    const svg = heldOutChart(
      [verdict({ url: 'https://docs.example/a?q=<x>&y' })],
      [{ ...sites[0]!, url: 'https://docs.example/a?q=<x>&y' }],
    );
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title id="title">');
    // URL parsing percent-encodes < and >; & still needs escaping.
    expect(svg).toContain('%3Cx%3E&amp;y');
    expect(svg).not.toContain('<x>');
    expect(svg).not.toMatch(/&y/);
  });

  it('draws one dot per fetch', () => {
    const svg = latencyChart([rec({}), rec({ latencyMs: 2000 }), rec({ latencyMs: null })]);
    expect(svg.match(/<circle /g)).toHaveLength(2);
  });

  it('shortens URLs for labels', () => {
    expect(shortUrl('https://www.ifixit.com/products/x/')).toBe('ifixit.com/products/x');
    expect(shortUrl('https://hn.algolia.com/?q=crawler')).toBe('hn.algolia.com/?q=crawler');
  });
});
