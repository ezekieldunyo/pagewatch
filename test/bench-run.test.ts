import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SitesFileSchema } from '../src/bench/sites.js';
import { FetchFailed, RateLimited } from '../src/contextdev/errors.js';
import type { FetchResult, PageFetcher } from '../src/contextdev/types.js';
import { assertReady, NotReadyForDetection, runDetection, score } from '../src/bench/detect.js';
import { LabelStore, unlabelled } from '../src/bench/labels.js';
import { buildPairs } from '../src/bench/pairs.js';
import { FileResultsStore, MemoryResultsStore } from '../src/bench/results.js';
import {
  BenchStopped,
  collect,
  creditsSpent,
  Pacer,
  pagesForRound,
  phrasePresent,
  planOf,
  PLANS,
  ROUNDS,
  runRound,
  type BenchDeps,
  type Clock,
} from '../src/bench/run.js';
import type { Site } from '../src/bench/sites.js';
import { MemorySnapshotStore, pageSlug } from '../src/bench/snapshot-files.js';
import { PLAIN, renderDiff } from '../src/bench/textdiff.js';
import { sharedRegexRunner } from '../src/diff/safe-regex.js';
import { createTestDb } from './helpers.js';

const { db, reset, close } = createTestDb();
beforeEach(reset);
afterAll(async () => {
  await sharedRegexRunner().close();
  await close();
});

const SITES: Site[] = [
  { category: 'docs', url: 'https://docs.a.test/page', keyPhrase: 'Install guide', heldOut: true },
  { category: 'news', url: 'https://news.b.test/', keyPhrase: 'Top stories', heldOut: false },
];

/** A fake clock: sleep advances time instantly and logs the waits. */
function fakeClock(start = Date.parse('2026-12-05T10:00:00Z')): Clock & { slept: number[] } {
  let t = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => t,
    sleep: async (ms) => {
      slept.push(ms);
      t += ms;
    },
  };
}

/** Serves pages from a function; records calls. */
class ScriptedFetcher implements PageFetcher {
  calls: string[] = [];
  constructor(private readonly page: (url: string, n: number) => FetchResult | Error) {}
  async fetchPage(url: string): Promise<FetchResult> {
    this.calls.push(url);
    const r = this.page(url, this.calls.filter((u) => u === url).length);
    if (r instanceof Error) throw r;
    return r;
  }
}

const page = (markdown: string, creditsRemaining = 900): FetchResult => ({
  markdown,
  raw: {},
  latencyMs: 1200,
  creditsUsed: 1,
  creditsRemaining,
});

const quiet = { info: () => {}, warn: () => {} };
const deps = (over: Partial<BenchDeps>): BenchDeps => ({
  snapshots: new MemorySnapshotStore(),
  fetcher: new ScriptedFetcher(() => page('# Install guide\n\nTop stories')),
  store: new MemoryResultsStore(),
  sites: SITES,
  log: quiet,
  clock: fakeClock(),
  ...over,
});

describe('phrasePresent', () => {
  it('ignores case, whitespace, quote style and Markdown emphasis', () => {
    expect(phrasePresent('Simon Willison’s **Weblog**', "simon willison's weblog")).toBe(true);
    expect(phrasePresent('IMPROVEMENT\n\nfoo', 'improvement')).toBe(true);
    expect(phrasePresent('Raspberry Pi 5 – 8 GB', 'Raspberry Pi 5 - 8 GB')).toBe(true);
    expect(phrasePresent('nothing here', 'Install guide')).toBe(false);
  });
});

describe('runRound (collection only)', () => {
  it('saves the page text locally and records measurements, never content or verdicts', async () => {
    const snapshots = new MemorySnapshotStore();
    const store = new MemoryResultsStore();
    await runRound(deps({ snapshots, store }), ROUNDS[0]!);

    const [docs] = store.records();
    expect(docs).toMatchObject({
      ok: true,
      keyPhraseFound: true,
      creditsRemaining: 900,
      snapshotFile: `${pageSlug(SITES[0]!.url)}/A.md`,
    });
    expect(snapshots.read(docs!.snapshotFile!)).toBe('# Install guide\n\nTop stories');
    const json = JSON.stringify(store.records());
    expect(json).not.toContain('Top stories'); // no page content in results
    expect(json).not.toMatch(/alert|pair|changed/i); // no detector output
  });

  it('only fetches held-out pages in rounds D-F', async () => {
    const fetcher = new ScriptedFetcher(() => page('Install guide'));
    await runRound(deps({ fetcher }), ROUNDS[3]!);
    expect(fetcher.calls).toEqual(['https://docs.a.test/page']);
  });

  it('is resumable: pages already recorded for the round are skipped', async () => {
    const store = new MemoryResultsStore();
    const fetcher = new ScriptedFetcher(() => page('Install guide'));
    await runRound(deps({ fetcher, store, sites: [SITES[0]!] }), ROUNDS[0]!);
    await runRound(deps({ fetcher, store }), ROUNDS[0]!);
    expect(fetcher.calls).toEqual(['https://docs.a.test/page', 'https://news.b.test/']);
  });

  it('stops before exceeding the credit cap, counting failures as 1', async () => {
    const fetcher = new ScriptedFetcher((url) =>
      url.includes('docs') ? new FetchFailed('boom', 500) : page('x'),
    );
    const store = new MemoryResultsStore();
    await expect(runRound(deps({ fetcher, store, cap: 1 }), ROUNDS[0]!)).rejects.toMatchObject({
      reason: 'cap_reached',
    });
    expect(fetcher.calls).toHaveLength(1);
    expect(store.records()[0]).toMatchObject({
      ok: false,
      errorType: 'http_5xx',
      snapshotFile: null,
    });
    expect(creditsSpent(store.records())).toBe(1);
  });

  it('stops everything when Context.dev is out of credits', async () => {
    const fetcher = new ScriptedFetcher(() => new FetchFailed('no credits', 402, 'USAGE_EXCEEDED'));
    await expect(runRound(deps({ fetcher }), ROUNDS[0]!)).rejects.toBeInstanceOf(BenchStopped);
    expect(fetcher.calls).toHaveLength(1);
  });

  it('retries a 429 once after Retry-After', async () => {
    const clock = fakeClock();
    const fetcher = new ScriptedFetcher((_url, n) =>
      n === 1 ? new RateLimited('slow down', 20) : page('Install guide'),
    );
    const [rec] = await runRound(deps({ fetcher, clock, sites: [SITES[0]!] }), ROUNDS[0]!);
    expect(rec).toMatchObject({ ok: true });
    expect(clock.slept).toContain(20_000);
  });
});

describe('Pacer', () => {
  it('keeps a global gap and a longer per-host gap', async () => {
    const clock = fakeClock(0);
    const p = new Pacer(clock, 6_500, 10_000);
    await p.wait('https://a.test/1'); // t=0
    await p.wait('https://b.test/1'); // global gap
    await p.wait('https://b.test/2'); // host gap from the previous b.test request
    expect(clock.slept).toEqual([6_500, 10_000]);
  });
});

describe('collect', () => {
  it('runs the rounds on schedule from the first fetch, resuming where it left off', async () => {
    const clock = fakeClock();
    const store = new MemoryResultsStore();
    const fetcher = new ScriptedFetcher(() => page('Install guide'));
    await collect(deps({ clock, store, fetcher }), ROUNDS.slice(0, 2));
    const times = store.records().map((r) => `${r.round}@${r.at.slice(11, 16)}`);
    expect(times[0]).toBe('A@10:00');
    expect(times.filter((t) => t.startsWith('B'))[0]!.slice(2, 4)).toBe('14'); // +4 h

    const calls = fetcher.calls.length;
    await collect(deps({ clock, store, fetcher }), ROUNDS.slice(0, 2));
    expect(fetcher.calls.length).toBe(calls);
  });
});

/** Collect 3 rounds where the docs page really changes and the news page never does. */
async function collectThreeRounds() {
  const snapshots = new MemorySnapshotStore();
  const store = new MemoryResultsStore();
  let version = 1;
  const fetcher = new ScriptedFetcher((url) =>
    url.includes('docs')
      ? page(`# Install guide\n\nRequires version ${version} or later.`)
      : page('# News\n\nTop stories'),
  );
  const d = deps({ snapshots, store, fetcher });
  for (const round of ROUNDS.slice(0, 3)) {
    await runRound(d, round);
    version++;
  }
  return { snapshots, store };
}

describe('pairs and labels', () => {
  it('pairs consecutive fetches per page and marks byte-identical ones', async () => {
    const { store } = await collectThreeRounds();
    const pairs = buildPairs(store.records());
    expect(pairs.map((p) => `${p.url}#${p.from.round}${p.to.round}:${p.identical}`).sort()).toEqual(
      [
        'https://docs.a.test/page#AB:false',
        'https://docs.a.test/page#BC:false',
        'https://news.b.test/#AB:true',
        'https://news.b.test/#BC:true',
      ],
    );
  });

  it('only asks about changed pairs, and a label only counts for the content it was given for', async () => {
    const { store } = await collectThreeRounds();
    const pairs = buildPairs(store.records());
    const labels = new LabelStore(null, 'test');
    expect(unlabelled(pairs, labels)).toHaveLength(2);
    labels.set(
      pairs.find((p) => !p.identical)!,
      'real',
    );
    expect(unlabelled(pairs, labels)).toHaveLength(1);

    const changed = { ...pairs.find((p) => !p.identical)!, to: { ...pairs[0]!.to, hash: 'other' } };
    expect(labels.get(changed)).toBeNull();
  });
});

describe('renderDiff', () => {
  it('shows changed lines with context and highlights the changed words', () => {
    const before = 'a\nb\nPrice: $10 today\nc\nd\ne\nf\ng';
    const after = 'a\nb\nPrice: $12 today\nc\nd\ne\nf\ng';
    const { lines, stats } = renderDiff(before, after, PLAIN, 1);
    expect(stats).toEqual({ added: 1, removed: 1, hunks: 1 });
    expect(lines).toEqual([
      '@@ line 2 @@',
      '  b',
      '- Price: $[-10-] today',
      '+ Price: ${+12+} today',
      '  c',
    ]);
  });
});

describe('detection gate and replay', () => {
  it('refuses until every round is collected and every changed pair is labelled', async () => {
    const { store } = await collectThreeRounds();
    const labels = new LabelStore(null, 'test');
    const three = ROUNDS.slice(0, 3);
    expect(() => assertReady(store.records(), SITES, ROUNDS, labels)).toThrow(/round\(s\) D, E, F/);
    expect(() => assertReady(store.records(), SITES, three, labels)).toThrow(NotReadyForDetection);
    for (const p of unlabelled(buildPairs(store.records()), labels)) labels.set(p, 'real');
    expect(() => assertReady(store.records(), SITES, three, labels)).not.toThrow();
  });

  it('runs the real pipeline on the pairs and scores it against the labels', async () => {
    const { store, snapshots } = await collectThreeRounds();
    const labels = new LabelStore(null, 'test');
    const pairs = buildPairs(store.records());
    const [first, second] = pairs.filter((p) => !p.identical);
    labels.set(first!, 'real');
    labels.set(second!, 'unsure');

    const verdicts = await runDetection({ db, records: store.records(), snapshots, labels });
    expect(verdicts).toHaveLength(4);
    const docs = verdicts.filter((v) => v.url.includes('docs'));
    expect(docs.every((v) => v.normalizedChanged && v.alerted)).toBe(true);
    const news = verdicts.filter((v) => v.url.includes('news'));
    expect(news.every((v) => v.labelSource === 'identical' && !v.alerted)).toBe(true);

    // The unsure pair is left out of the score.
    expect(score(verdicts, (v) => v.alerted)).toMatchObject({ tp: 1, fp: 0, fn: 0, tn: 2 });
  });
});

describe('plans', () => {
  const realSites = SitesFileSchema.parse(
    JSON.parse(readFileSync('bench/sites.json', 'utf8')),
  ).sites;
  const planned = (id: keyof typeof PLANS) =>
    PLANS[id].rounds.reduce((n, r) => n + pagesForRound(realSites, r).length, 0);

  it('treats a results file without a plan as the day-6 run', () => {
    expect(planOf({}).id).toBe('day6');
    expect(planOf({ plan: 'heldout2' }).id).toBe('heldout2');
  });

  it('held-out set 2: the 10 held-out pages, 4 rounds 6 h apart, 40 fetches under a 45 cap', () => {
    const plan = PLANS.heldout2;
    expect(plan.rounds.map((r) => r.offsetHours)).toEqual([0, 6, 12, 18]);
    for (const r of plan.rounds) {
      expect(pagesForRound(realSites, r).map((s) => s.url)).toEqual(
        realSites.filter((s) => s.heldOut).map((s) => s.url),
      );
    }
    expect(planned('heldout2')).toBe(40);
    expect(plan.creditCap).toBe(45);
  });

  it('keeps the day-6 plan as it ran', () => {
    expect(planned('day6')).toBe(87);
    expect(PLANS.day6.creditCap).toBe(100);
  });
});

describe('FileResultsStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pagewatch-results-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses to open a missing file without initial values', () => {
    expect(() => new FileResultsStore(join(dir, 'missing.json'))).toThrow(/doesn't exist/);
  });

  it('saves a new run with its plan and reads it back', async () => {
    const path = join(dir, '2026-12-07.json');
    const store = new FileResultsStore(path, {
      runId: '2026-12-07',
      plan: 'heldout2',
      creditCap: 45,
      sitesFile: 'bench/sites.json',
    });
    await store.save();
    const again = new FileResultsStore(path);
    expect(planOf(again.file()).id).toBe('heldout2');
    expect(again.records()).toEqual([]);
  });
});
