/**
 * Change-detection corpus runner. Each folder in test/corpus/ holds a snapshot
 * pair (before.md, after.md) and case.json with the expected verdict:
 *   { "changed": boolean, "diffIncludes"?: string[], "note": string }
 *
 * Reports precision and recall over the whole corpus. The cases were written
 * from what a user would call a "real" change, not from the algorithm: if one
 * fails, fix the detector, not the case.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffSnapshots, type SnapshotDiff } from '../src/diff/detect.js';

type Case = { changed: boolean; diffIncludes?: string[]; note: string };

const CORPUS = join(import.meta.dirname, 'corpus');
// statSync, not Dirent.isDirectory(): synced folders (OneDrive) can show up
// as reparse points, which Dirent reports as symlinks.
const cases = readdirSync(CORPUS)
  .filter((name) => statSync(join(CORPUS, name)).isDirectory())
  .sort()
  .map((name) => {
    const dir = join(CORPUS, name);
    return {
      name,
      before: readFileSync(join(dir, 'before.md'), 'utf8'),
      after: readFileSync(join(dir, 'after.md'), 'utf8'),
      expected: JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as Case,
    };
  });

/** All text a user would see in the diff. */
function diffText(diff: SnapshotDiff): string {
  return diff.blocks
    .map((b) => (b.kind === 'modified' ? `${b.before}\n${b.after}` : b.text))
    .join('\n');
}

const results = cases.map((c) => {
  const diff = diffSnapshots(c.before, c.after);
  const missing = diff.changed
    ? (c.expected.diffIncludes ?? []).filter((s) => !diffText(diff).includes(s))
    : [];
  return { ...c, diff, missing };
});

describe('change-detection corpus', () => {
  it('has enough cases of both kinds', () => {
    expect(cases.length).toBeGreaterThanOrEqual(32);
    expect(cases.filter((c) => c.expected.changed).length).toBeGreaterThanOrEqual(5);
    expect(cases.filter((c) => !c.expected.changed).length).toBeGreaterThanOrEqual(5);
  });

  it('reaches 90%+ precision and recall', () => {
    const tp = results.filter((r) => r.expected.changed && r.diff.changed).length;
    const fp = results.filter((r) => !r.expected.changed && r.diff.changed).length;
    const fn = results.filter((r) => r.expected.changed && !r.diff.changed).length;
    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 1 : tp / (tp + fn);

    const rows = results.map((r) => {
      const ok = r.expected.changed === r.diff.changed && r.missing.length === 0;
      const verdict = r.diff.changed ? 'changed' : 'same';
      const extra = r.missing.length ? ` (diff missing: ${r.missing.join(', ')})` : '';
      return `  ${ok ? 'ok  ' : 'FAIL'} ${r.name.padEnd(32)} ${verdict}${extra}`;
    });
    console.info(
      `\nCorpus: ${results.length} cases, TP ${tp}, FP ${fp}, FN ${fn}\n` +
        `Precision ${(precision * 100).toFixed(1)}%, recall ${(recall * 100).toFixed(1)}%\n` +
        rows.join('\n'),
    );

    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  });

  it.each(results.filter((r) => r.expected.changed).map((r) => [r.name, r] as const))(
    '%s: the diff shows the real change',
    (_name, r) => {
      expect(r.diff.changed).toBe(true);
      expect(r.missing).toEqual([]);
    },
  );
});
