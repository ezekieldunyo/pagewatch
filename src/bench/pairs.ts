/**
 * Consecutive snapshot pairs per page: what gets labelled and evaluated.
 * A pair is two successful fetches of the same page in round order.
 */
import type { FetchRecord, RoundId } from './run.js';

export type Pair = {
  /** Stable id: `<url>#<from>-><to>`. */
  id: string;
  url: string;
  category: FetchRecord['category'];
  from: { round: RoundId; at: string; file: string; hash: string };
  to: { round: RoundId; at: string; file: string; hash: string };
  /** Byte-identical Markdown: nothing changed, so no label is needed. */
  identical: boolean;
};

export const pairId = (url: string, from: RoundId, to: RoundId) => `${url}#${from}->${to}`;

export function buildPairs(records: FetchRecord[]): Pair[] {
  const byUrl = new Map<string, FetchRecord[]>();
  for (const r of records) {
    if (!r.ok || !r.snapshotFile || !r.rawHash) continue;
    const list = byUrl.get(r.url) ?? [];
    list.push(r);
    byUrl.set(r.url, list);
  }
  const pairs: Pair[] = [];
  for (const [url, list] of byUrl) {
    list.sort((a, b) => a.at.localeCompare(b.at));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]!;
      const b = list[i]!;
      pairs.push({
        id: pairId(url, a.round, b.round),
        url,
        category: b.category,
        from: { round: a.round, at: a.at, file: a.snapshotFile!, hash: a.rawHash! },
        to: { round: b.round, at: b.at, file: b.snapshotFile!, hash: b.rawHash! },
        identical: a.rawHash === b.rawHash,
      });
    }
  }
  return pairs;
}
