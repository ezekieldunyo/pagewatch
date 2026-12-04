/** A word-level piece of a modified block. */
export type WordPart = { value: string; added?: boolean; removed?: boolean };

export type BlockChange =
  | { kind: 'added'; section: string | null; text: string }
  | { kind: 'removed'; section: string | null; text: string }
  | { kind: 'modified'; section: string | null; before: string; after: string; words: WordPart[] };

export type SnapshotDiff = {
  changed: boolean;
  blocks: BlockChange[];
  summary: string;
};

/**
 * Baseline (task 1 of day 3): raw text comparison, no normalization. Replaced
 * by the real block-level detector in task 3. Kept this simple on purpose so
 * the corpus runner shows how much noise raw comparison lets through.
 */
export function diffSnapshots(before: string, after: string): SnapshotDiff {
  if (before === after) return { changed: false, blocks: [], summary: 'No change' };
  return {
    changed: true,
    blocks: [{ kind: 'modified', section: null, before, after, words: [] }],
    summary: 'Page changed',
  };
}
