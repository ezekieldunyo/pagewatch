/**
 * Runs Pagewatch's real pipeline (normalization, block diff, churn
 * suppression) on the labelled pairs, AFTER labelling is finished.
 *
 * Each page's snapshots are replayed in order into the bench database through
 * `storeFetchResult`, exactly as the worker would have stored them, so churn
 * history builds up the same way. Two verdicts are recorded per pair:
 * - `normalizedChanged`: normalization alone (a hash-only monitor alerts);
 * - `alerted`: Pagewatch's verdict (normalization + churn suppression).
 */
import { eq, inArray } from 'drizzle-orm';
import { storeFetchResult } from '../crawl/snapshot.js';
import type { Db } from '../db/client.js';
import { snapshots, watches } from '../db/schema.js';
import { diffNormalized } from '../diff/detect.js';
import { CURRENT_RULES, type RulesVersion } from '../diff/normalize.js';
import { sharedRegexRunner } from '../diff/safe-regex.js';
import { normalizePairForWatch } from '../diff/watch-normalize.js';
import { unlabelled, type Label, type LabelStore } from './labels.js';
import { buildPairs, pairId } from './pairs.js';
import { pagesForRound, type FetchRecord, type Round } from './run.js';
import type { Site } from './sites.js';
import type { SnapshotStore } from './snapshot-files.js';

export type PairVerdict = {
  id: string;
  url: string;
  category: Site['category'];
  /** The human label; identical pairs are "noise" by definition (nothing changed). */
  label: Label;
  labelSource: 'human' | 'identical';
  normalizedChanged: boolean;
  changedBlocks: number;
  suppressedBlocks: number;
  alerted: boolean;
  summary: string | null;
};

export class NotReadyForDetection extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotReadyForDetection';
  }
}

/** Refuse unless every round is collected and every changed pair is labelled. */
export function assertReady(
  records: FetchRecord[],
  sites: Site[],
  rounds: Round[],
  labels: LabelStore,
): void {
  const missing = rounds.filter(
    (r) => records.filter((x) => x.round === r.id).length < pagesForRound(sites, r).length,
  );
  if (missing.length) {
    throw new NotReadyForDetection(
      `Collection isn't finished: round(s) ${missing.map((r) => r.id).join(', ')} still to run.`,
    );
  }
  const left = unlabelled(buildPairs(records), labels);
  if (left.length) {
    throw new NotReadyForDetection(
      `${left.length} pair(s) still need a label. Run \`pnpm bench:label\` first; ` +
        'the detector only runs once labelling is finished.',
    );
  }
}

export async function runDetection(deps: {
  db: Db;
  records: FetchRecord[];
  snapshots: SnapshotStore;
  labels: LabelStore;
  /** Which version of the noise rules to replay with (default: the app's). */
  rules?: RulesVersion;
}): Promise<PairVerdict[]> {
  const rules = deps.rules ?? CURRENT_RULES;
  const pairs = new Map(buildPairs(deps.records).map((p) => [p.id, p]));
  const ok = deps.records
    .filter((r) => r.ok && r.snapshotFile)
    .sort((a, b) => a.at.localeCompare(b.at));
  const urls = [...new Set(ok.map((r) => r.url))];

  // Start from a clean slate for these pages (cascades to snapshots, changes, churn history).
  if (urls.length) await deps.db.delete(watches).where(inArray(watches.url, urls));

  const verdicts: PairVerdict[] = [];
  for (const url of urls) {
    const [watch] = await deps.db
      .insert(watches)
      .values({ url, label: 'bench', active: false })
      .returning();
    let prev: { record: FetchRecord; markdown: string; hash: string } | null = null;
    for (const record of ok.filter((r) => r.url === url)) {
      const markdown = deps.snapshots.read(record.snapshotFile!);
      const outcome = await storeFetchResult(
        deps.db,
        watch!,
        {
          markdown,
          raw: { bench: true },
          latencyMs: record.latencyMs ?? 0,
          creditsUsed: record.creditsUsed,
        },
        sharedRegexRunner(),
        rules,
      );
      await deps.db
        .update(snapshots)
        .set({ fetchedAt: new Date(record.at) })
        .where(eq(snapshots.id, outcome.snapshot.id));

      if (prev) {
        const pair = pairs.get(pairId(url, prev.record.round, record.round))!;
        const normalizedChanged = prev.hash !== outcome.snapshot.contentHash;
        const n = normalizedChanged
          ? await normalizePairForWatch(prev.markdown, markdown, [], sharedRegexRunner(), rules)
          : null;
        const changedBlocks = n ? diffNormalized(n.previous, n.current).blocks.length : 0;
        const stored = outcome.change?.diff as { blocks?: unknown[] } | undefined;
        const alertedBlocks = stored?.blocks?.length ?? 0;
        const human = deps.labels.get(pair);
        verdicts.push({
          id: pair.id,
          url,
          category: pair.category,
          label: pair.identical ? 'noise' : human!.label,
          labelSource: pair.identical ? 'identical' : 'human',
          normalizedChanged,
          changedBlocks,
          suppressedBlocks: Math.max(0, changedBlocks - alertedBlocks),
          alerted: outcome.change !== null,
          summary: outcome.change?.summary ?? null,
        });
      }
      prev = { record, markdown, hash: outcome.snapshot.contentHash };
    }
  }
  return verdicts;
}

export type Score = {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number | null;
  recall: number | null;
  /** False alerts among pages that did not really change. */
  falsePositiveRate: number | null;
};

/** Precision/recall over pairs labelled real or noise. Unsure pairs are excluded. */
export function score(verdicts: PairVerdict[], alertOf: (v: PairVerdict) => boolean): Score {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (const v of verdicts) {
    if (v.label === 'unsure') continue;
    const alert = alertOf(v);
    if (v.label === 'real') {
      if (alert) tp++;
      else fn++;
    } else if (alert) fp++;
    else tn++;
  }
  const ratio = (a: number, b: number) => (b === 0 ? null : a / b);
  return {
    tp,
    fp,
    fn,
    tn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    falsePositiveRate: ratio(fp, fp + tn),
  };
}
