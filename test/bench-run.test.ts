import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { FetchFailed, RateLimited } from '../src/contextdev/errors.js';
import type { FetchResult, PageFetcher } from '../src/contextdev/types.js';
import { MemoryResultsStore } from '../src/bench/results.js';
import {
  BenchStopped,
  collect,
  creditsSpent,
  Pacer,
  phrasePresent,
  ROUNDS,
  runRound,
  type BenchDeps,
  type Clock,
  type FetchRecord,
} from '../src/bench/run.js';
import type { Site } from '../src/bench/sites.js';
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
  db,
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

describe('runRound', () => {
  it('records each fetch with credits, phrase check and a pair verdict', async () => {
    let version = 0;
    const fetcher = new ScriptedFetcher((url) =>
      url.includes('docs')
        ? page(`# Install guide\n\nVersion ${version}`)
        : page('# News\n\nTop stories\n\nUpdated 3 hours ago'),
    );
    const store = new MemoryResultsStore();
    const d = deps({ fetcher, store });

    await runRound(d, ROUNDS[0]!);
    version = 1; // docs page really changes; the news page only changes its timestamp
    const second = await runRound(d, ROUNDS[1]!);

    expect(store.records()).toHaveLength(4);
    const [docs, news] = second;
    expect(docs).toMatchObject({ ok: true, keyPhraseFound: true, creditsRemaining: 900 });
    expect(docs!.pair).toMatchObject({ rawChanged: true, normalizedChanged: true, alerted: true });
    expect(news!.pair).toMatchObject({ rawChanged: false, alerted: false });
    expect(store.records()[0]!.pair).toBeNull(); // first fetch is the baseline
    expect(JSON.stringify(store.records())).not.toContain('Version 1'); // no page content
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
    expect(store.records()[0]).toMatchObject({ ok: false, errorType: 'http_5xx' });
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
    const times = store.records().map((r: FetchRecord) => `${r.round}@${r.at.slice(11, 16)}`);
    expect(times[0]).toBe('A@10:00');
    expect(times.filter((t) => t.startsWith('B'))[0]!.slice(2, 4)).toBe('14'); // +4 h

    // Running again does nothing more.
    const calls = fetcher.calls.length;
    await collect(deps({ clock, store, fetcher }), ROUNDS.slice(0, 2));
    expect(fetcher.calls.length).toBe(calls);
  });
});
