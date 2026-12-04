import { normalize } from './normalize.js';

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
 * Interim (day 3 task 2): compares normalized text as one block. Replaced by
 * the block-level detector in task 3.
 */
export function diffSnapshots(before: string, after: string): SnapshotDiff {
  if (normalize(before).text === normalize(after).text) {
    return { changed: false, blocks: [], summary: 'No change' };
  }
  return {
    changed: true,
    blocks: [{ kind: 'modified', section: null, before, after, words: [] }],
    summary: 'Page changed',
  };
}
