/**
 * Day-6 benchmark harness: collection only. Fetches the pages in
 * bench/sites.json, saves each page's Markdown locally (bench/snapshots/,
 * git-ignored) and records one entry per fetch in the results file.
 *
 * Change detection deliberately does NOT run here: the pairs are labelled
 * by a person first (`pnpm bench:label`), blind to the detector, and only
 * then does `pnpm bench:detect` run Pagewatch's pipeline on them.
 *
 * Credit safety:
 * - a hard cap: before each request, the credits already spent (as the API
 *   reported them; 1 assumed for a failure) plus 1 must not exceed `cap`;
 * - stops everything on 402 / USAGE_EXCEEDED or an auth error;
 * - one request at a time, at least `minGapMs` apart (10/min), and at least
 *   `hostGapMs` between two requests to the same host;
 * - resumable: a page already recorded for a round is never fetched again.
 */
import { createHash } from 'node:crypto';
import {
  AuthError,
  ContextDevError,
  FetchFailed,
  RateLimited,
  Timeout,
} from '../contextdev/errors.js';
import type { FetchResult, PageFetcher } from '../contextdev/types.js';
import type { Site } from './sites.js';
import type { ResultsStore } from './results.js';
import type { SnapshotStore } from './snapshot-files.js';

export type RoundId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type Round = { id: RoundId; offsetHours: number; pages: 'all' | 'heldOut' };

/** The approved schedule (docs/REPORT.md): A-C benchmark, D-F held-out corpus. */
export const ROUNDS: Round[] = [
  { id: 'A', offsetHours: 0, pages: 'all' },
  { id: 'B', offsetHours: 4, pages: 'all' },
  { id: 'C', offsetHours: 8, pages: 'all' },
  { id: 'D', offsetHours: 24, pages: 'heldOut' },
  { id: 'E', offsetHours: 36, pages: 'heldOut' },
  { id: 'F', offsetHours: 48, pages: 'heldOut' },
];

export const CREDIT_CAP = 100;

/**
 * Held-out set 2 (approved 2026-12-07): the same 10 held-out pages, 4 rounds
 * about 6 hours apart, 40 credits planned. Collected after rules v2 were
 * frozen, and labelled blind before `pnpm bench:detect` runs.
 */
export const HELDOUT2_ROUNDS: Round[] = [
  { id: 'A', offsetHours: 0, pages: 'heldOut' },
  { id: 'B', offsetHours: 6, pages: 'heldOut' },
  { id: 'C', offsetHours: 12, pages: 'heldOut' },
  { id: 'D', offsetHours: 18, pages: 'heldOut' },
];

export const PLAN_IDS = ['day6', 'heldout2'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type Plan = { id: PlanId; title: string; creditCap: number; rounds: Round[] };

export const PLANS: Record<PlanId, Plan> = {
  day6: {
    id: 'day6',
    title: 'Day 6: benchmark (A-C, 19 pages) and held-out set 1 (D-F, 10 pages)',
    creditCap: CREDIT_CAP,
    rounds: ROUNDS,
  },
  heldout2: {
    id: 'heldout2',
    title: 'Held-out set 2: 10 held-out pages, 4 rounds 6 h apart',
    creditCap: 45,
    rounds: HELDOUT2_ROUNDS,
  },
};

/** A results file without a plan is the original day-6 run. */
export const planOf = (file: { plan?: PlanId }): Plan => PLANS[file.plan ?? 'day6'];

export type ErrorType =
  | 'rate_limited'
  | 'timeout'
  | 'auth'
  | 'out_of_credits'
  | 'http_4xx'
  | 'http_5xx'
  | 'network'
  | 'no_markdown'
  | 'other';

/** One fetch. Everything the analysis needs, without the page content itself. */
export type FetchRecord = {
  round: RoundId;
  at: string;
  category: Site['category'];
  url: string;
  ok: boolean;
  errorType: ErrorType | null;
  errorMessage: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  markdownChars: number | null;
  /** sha256 of the raw markdown, so identical fetches are visible without the text. */
  rawHash: string | null;
  keyPhraseFound: boolean | null;
  creditsUsed: number | null;
  creditsRemaining: number | null;
  /** The saved Markdown, relative to bench/snapshots/<run>/ (null on failure). */
  snapshotFile: string | null;
};

export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export type Logger = { info: (msg: string) => void; warn: (msg: string) => void };

export type BenchDeps = {
  snapshots: SnapshotStore;
  fetcher: PageFetcher;
  store: ResultsStore;
  sites: Site[];
  log: Logger;
  clock?: Clock;
  cap?: number;
  minGapMs?: number;
  hostGapMs?: number;
};

export class BenchStopped extends Error {
  constructor(
    readonly reason: 'cap_reached' | 'out_of_credits' | 'auth',
    message: string,
  ) {
    super(message);
    this.name = 'BenchStopped';
  }
}

/** Lowercase, straight quotes, no Markdown emphasis or escapes, single spaces. */
export function normalizeForPhrase(text: string): string {
  return text
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[*_`\\]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

export function phrasePresent(markdown: string, phrase: string): boolean {
  return normalizeForPhrase(markdown).includes(normalizeForPhrase(phrase));
}

export function classifyError(err: unknown): {
  type: ErrorType;
  status: number | null;
  message: string;
} {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (err instanceof RateLimited) return { type: 'rate_limited', status: 429, message };
  if (err instanceof AuthError) return { type: 'auth', status: err.status, message };
  if (err instanceof Timeout) return { type: 'timeout', status: 408, message };
  if (err instanceof FetchFailed) {
    if (err.status === 402 || err.errorCode === 'USAGE_EXCEEDED') {
      return { type: 'out_of_credits', status: err.status, message };
    }
    if (err.status === null) return { type: 'network', status: null, message };
    if (err.status === 200) return { type: 'no_markdown', status: 200, message };
    return { type: err.status >= 500 ? 'http_5xx' : 'http_4xx', status: err.status, message };
  }
  if (err instanceof ContextDevError) return { type: 'other', status: null, message };
  return { type: 'other', status: null, message };
}

/** Credits counted against the cap: what the API reported, 1 if it didn't say. */
export function creditsSpent(records: FetchRecord[]): number {
  return records.reduce((sum, r) => sum + (r.creditsUsed ?? 1), 0);
}

export function pagesForRound(sites: Site[], round: Round): Site[] {
  return round.pages === 'all' ? sites : sites.filter((s) => s.heldOut);
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Paces requests: global gap and per-host gap. */
export class Pacer {
  private last = -Infinity;
  private readonly lastByHost = new Map<string, number>();
  constructor(
    private readonly clock: Clock,
    private readonly minGapMs: number,
    private readonly hostGapMs: number,
  ) {}

  async wait(url: string): Promise<void> {
    const host = new URL(url).hostname;
    const due = Math.max(
      this.last + this.minGapMs,
      (this.lastByHost.get(host) ?? -Infinity) + this.hostGapMs,
    );
    const delay = due - this.clock.now();
    if (delay > 0) await this.clock.sleep(delay);
    const t = this.clock.now();
    this.last = t;
    this.lastByHost.set(host, t);
  }
}

/**
 * Fetch every page of one round that isn't recorded yet. Returns the new
 * records. Throws BenchStopped when the cap is reached or credits run out.
 */
export async function runRound(
  deps: BenchDeps,
  round: Round,
  pacer?: Pacer,
): Promise<FetchRecord[]> {
  const clock = deps.clock ?? realClock;
  const cap = deps.cap ?? CREDIT_CAP;
  const p = pacer ?? new Pacer(clock, deps.minGapMs ?? 6_500, deps.hostGapMs ?? 10_000);
  const done = new Set(
    deps.store
      .records()
      .filter((r) => r.round === round.id)
      .map((r) => r.url),
  );
  const out: FetchRecord[] = [];

  for (const site of pagesForRound(deps.sites, round)) {
    if (done.has(site.url)) continue;
    const spent = creditsSpent(deps.store.records());
    if (spent + 1 > cap) {
      throw new BenchStopped('cap_reached', `Credit cap reached: ${spent} of ${cap} spent.`);
    }

    await p.wait(site.url);
    let result: FetchResult | null = null;
    let failure: ReturnType<typeof classifyError> | null = null;
    try {
      result = await deps.fetcher.fetchPage(site.url);
    } catch (err) {
      failure = classifyError(err);
      // One polite retry after a 429, honouring Retry-After (max 5 minutes).
      if (err instanceof RateLimited) {
        const waitMs = Math.min((err.retryAfterSeconds ?? 60) * 1000, 300_000);
        deps.log.warn(`429 on ${site.url}; retrying once in ${Math.round(waitMs / 1000)} s`);
        await clock.sleep(waitMs);
        await p.wait(site.url);
        try {
          result = await deps.fetcher.fetchPage(site.url);
          failure = null;
        } catch (err2) {
          failure = classifyError(err2);
        }
      }
    }

    const at = new Date(clock.now()).toISOString();
    let record: FetchRecord;
    if (result) {
      const snapshotFile = deps.snapshots.write(site.url, round.id, result.markdown);
      record = {
        round: round.id,
        at,
        category: site.category,
        url: site.url,
        ok: true,
        errorType: null,
        errorMessage: null,
        httpStatus: 200,
        latencyMs: result.latencyMs,
        markdownChars: result.markdown.length,
        rawHash: sha256(result.markdown),
        keyPhraseFound: phrasePresent(result.markdown, site.keyPhrase),
        creditsUsed: result.creditsUsed,
        creditsRemaining: result.creditsRemaining ?? null,
        snapshotFile,
      };
    } else {
      const f = failure!;
      record = {
        round: round.id,
        at,
        category: site.category,
        url: site.url,
        ok: false,
        errorType: f.type,
        errorMessage: f.message.slice(0, 500),
        httpStatus: f.status,
        latencyMs: null,
        markdownChars: null,
        rawHash: null,
        keyPhraseFound: null,
        creditsUsed: null, // counted as 1 against the cap
        creditsRemaining: null,
        snapshotFile: null,
      };
    }
    await deps.store.append(record);
    out.push(record);

    const total = creditsSpent(deps.store.records());
    deps.log.info(
      `[${round.id}] ${record.ok ? 'ok ' : 'ERR'} ${site.url} ` +
        (record.ok
          ? `${record.latencyMs} ms, ${record.markdownChars} chars, phrase ${record.keyPhraseFound ? 'found' : 'MISSING'}`
          : `${record.errorType}: ${record.errorMessage}`) +
        ` | credits: ${record.creditsUsed ?? '?'} used, ${record.creditsRemaining ?? '?'} left, ${total}/${cap} this run`,
    );

    if (record.errorType === 'out_of_credits') {
      throw new BenchStopped('out_of_credits', 'Context.dev reports no credits left. Stopping.');
    }
    if (record.errorType === 'auth') {
      throw new BenchStopped('auth', 'Context.dev rejected the API key. Stopping.');
    }
  }
  return out;
}

/** When a round is due, measured from the start of round A. */
export function roundDueAt(startMs: number, round: Round): number {
  return startMs + round.offsetHours * 3_600_000;
}

/**
 * Run all rounds on schedule. Resumable: the start time is the first
 * record's time, finished rounds are skipped, and a round that is overdue
 * (machine was off) runs as soon as possible.
 */
export async function collect(deps: BenchDeps, rounds: Round[] = ROUNDS): Promise<void> {
  const clock = deps.clock ?? realClock;
  const pacer = new Pacer(clock, deps.minGapMs ?? 6_500, deps.hostGapMs ?? 10_000);
  const first = deps.store.records()[0];
  const start = first ? Date.parse(first.at) : clock.now();
  for (const round of rounds) {
    const expected = pagesForRound(deps.sites, round).length;
    const have = deps.store.records().filter((r) => r.round === round.id).length;
    if (have >= expected) continue;
    const due = roundDueAt(start, round);
    const wait = due - clock.now();
    if (wait > 0) {
      deps.log.info(`Round ${round.id} is due at ${new Date(due).toISOString()}; waiting.`);
      await clock.sleep(wait);
    }
    deps.log.info(`Round ${round.id}: ${expected - have} page(s).`);
    await runRound(deps, round, pacer);
  }
  deps.log.info('All rounds done.');
}
