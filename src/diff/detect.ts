/**
 * Block-level change detection between two snapshots (pure functions, no DB).
 * Churn suppression, which needs per-watch history, lives in ./churn.ts.
 */
import { diffArrays, diffWords } from 'diff';
import { normalize, type Block, type Normalized } from './normalize.js';

/** A word-level piece of a modified block. */
export type WordPart = { value: string; added?: boolean; removed?: boolean };

type Located = {
  section: string | null;
  /** Stable-ish identity of the block's position, for churn tracking. */
  key: string;
};

export type BlockChange = Located &
  (
    | { kind: 'added'; text: string }
    | { kind: 'removed'; text: string }
    | { kind: 'modified'; before: string; after: string; words: WordPart[] }
  );

export type SnapshotDiff = {
  changed: boolean;
  blocks: BlockChange[];
  summary: string;
};

/** Blocks this similar (shared words / longer block) pair up as "modified". */
const MODIFIED_SIMILARITY = 0.4;

/**
 * Position key: section + block kind + its index among blocks of that kind in
 * that section. A rotating "deal of the day" paragraph keeps the same key from
 * crawl to crawl even though its text changes every time.
 */
function keyBlocks(blocks: Block[]): string[] {
  const counts = new Map<string, number>();
  return blocks.map((b) => {
    const base = `${b.section ?? ''}|${b.kind}`;
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/** The block kind encoded in a position key (sections can contain `|`). */
export function blockKindOfKey(key: string): Block['kind'] {
  return key.split('|').at(-2) as Block['kind'];
}

/** Runs of letters or digits: "$29/month" -> ["29", "month"]. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Multiset word overlap, 0..1, relative to the longer block. */
export function similarity(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wa.length === 0 && wb.length === 0) return 1;
  const counts = new Map<string, number>();
  for (const w of wa) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared++;
      counts.set(w, n - 1);
    }
  }
  return shared / Math.max(wa.length, wb.length);
}

function wordParts(before: string, after: string): WordPart[] {
  return diffWords(before, after).map((p) => ({
    value: p.value,
    ...(p.added ? { added: true } : {}),
    ...(p.removed ? { removed: true } : {}),
  }));
}

/** Diff two normalized block lists into added / removed / modified blocks. */
export function diffBlocks(before: Block[], after: Block[]): BlockChange[] {
  const beforeKeys = keyBlocks(before);
  const afterKeys = keyBlocks(after);
  const parts = diffArrays(
    before.map((b) => b.text),
    after.map((b) => b.text),
  );

  const changes: BlockChange[] = [];
  let i = 0; // index into before
  let j = 0; // index into after
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!;
    const n = part.value.length;
    if (!part.added && !part.removed) {
      i += n;
      j += n;
      continue;
    }
    if (part.removed) {
      // A removal followed by an addition is a replacement: pair up similar
      // blocks as "modified", the rest stay removed/added.
      const next = parts[p + 1];
      const addedCount = next?.added ? next.value.length : 0;
      const removedIdx = Array.from({ length: n }, (_, k) => i + k);
      const addedIdx = Array.from({ length: addedCount }, (_, k) => j + k);
      const pairs = Math.min(removedIdx.length, addedIdx.length);
      for (let k = 0; k < pairs; k++) {
        const b = before[removedIdx[k]!]!;
        const a = after[addedIdx[k]!]!;
        if (similarity(b.text, a.text) >= MODIFIED_SIMILARITY) {
          changes.push({
            kind: 'modified',
            section: a.section,
            key: afterKeys[addedIdx[k]!]!,
            before: b.text,
            after: a.text,
            words: wordParts(b.text, a.text),
          });
        } else {
          changes.push({
            kind: 'removed',
            section: b.section,
            key: beforeKeys[removedIdx[k]!]!,
            text: b.text,
          });
          changes.push({
            kind: 'added',
            section: a.section,
            key: afterKeys[addedIdx[k]!]!,
            text: a.text,
          });
        }
      }
      for (const idx of removedIdx.slice(pairs)) {
        const b = before[idx]!;
        changes.push({ kind: 'removed', section: b.section, key: beforeKeys[idx]!, text: b.text });
      }
      for (const idx of addedIdx.slice(pairs)) {
        const a = after[idx]!;
        changes.push({ kind: 'added', section: a.section, key: afterKeys[idx]!, text: a.text });
      }
      i += n;
      j += addedCount;
      if (addedCount) p++;
      continue;
    }
    // A pure addition.
    for (let k = 0; k < n; k++) {
      const a = after[j + k]!;
      changes.push({ kind: 'added', section: a.section, key: afterKeys[j + k]!, text: a.text });
    }
    j += n;
  }
  return changes;
}

/** "2 sections changed: Pricing, Changelog" */
export function summarize(changes: BlockChange[]): string {
  if (changes.length === 0) return 'No change';
  const sections: string[] = [];
  for (const c of changes) {
    const name = c.section ?? 'Top of page';
    if (!sections.includes(name)) sections.push(name);
  }
  const shown = sections.slice(0, 3).join(', ');
  const more = sections.length > 3 ? ` and ${sections.length - 3} more` : '';
  const noun = sections.length === 1 ? 'section' : 'sections';
  return `${sections.length} ${noun} changed: ${shown}${more}`;
}

/** Compare two already-normalized snapshots. Fast path: identical text means no change. */
export function diffNormalized(before: Normalized, after: Normalized): SnapshotDiff {
  if (before.text === after.text) return { changed: false, blocks: [], summary: 'No change' };
  const blocks = diffBlocks(before.blocks, after.blocks);
  return { changed: blocks.length > 0, blocks, summary: summarize(blocks) };
}

/** Compare two raw Markdown snapshots (default normalization, no per-watch rules). */
export function diffSnapshots(before: string, after: string): SnapshotDiff {
  return diffNormalized(normalize(before), normalize(after));
}
