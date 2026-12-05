/**
 * A plain before/after text diff for the labelling tool: changed lines with a
 * little context, and the changed words highlighted inside modified lines.
 * Deliberately raw (no Pagewatch normalization), so the labeller sees exactly
 * what changed, not what the detector thinks matters.
 */
import { diffLines, diffWordsWithSpace } from 'diff';

export type Style = {
  removed: (s: string) => string;
  added: (s: string) => string;
  removedWord: (s: string) => string;
  addedWord: (s: string) => string;
  dim: (s: string) => string;
};

const esc = (code: string) => (s: string) => `\u001b[${code}m${s}\u001b[0m`;
export const ANSI: Style = {
  removed: esc('31'),
  added: esc('32'),
  removedWord: esc('41;97'),
  addedWord: esc('42;30'),
  dim: esc('2'),
};
export const PLAIN: Style = {
  removed: (s) => s,
  added: (s) => s,
  removedWord: (s) => `[-${s}-]`,
  addedWord: (s) => `{+${s}+}`,
  dim: (s) => s,
};

export type DiffStats = { added: number; removed: number; hunks: number };

/** Long lines (minified text, tables) are cut around the change. */
const MAX_LINE = 400;

function clip(line: string): string {
  return line.length > MAX_LINE
    ? `${line.slice(0, MAX_LINE)} …(+${line.length - MAX_LINE} chars)`
    : line;
}

/** Highlight changed words of a line pair; long lines are trimmed to the changed region. */
function wordPair(before: string, after: string, style: Style): [string, string] {
  const parts = diffWordsWithSpace(before, after);
  let a = '';
  let b = '';
  for (const p of parts) {
    if (p.added) b += style.addedWord(p.value);
    else if (p.removed) a += style.removedWord(p.value);
    else {
      const v = p.value.length > 120 ? `${p.value.slice(0, 50)} … ${p.value.slice(-50)}` : p.value;
      a += v;
      b += v;
    }
  }
  return [a, b];
}

/**
 * Render the diff as display lines: `-`/`+` lines, `@@` separators between
 * hunks, `context` unchanged lines around each change.
 */
export function renderDiff(
  before: string,
  after: string,
  style: Style = PLAIN,
  context = 2,
): { lines: string[]; stats: DiffStats } {
  const parts = diffLines(before, after);
  type Row = { kind: ' ' | '-' | '+'; text: string };
  const rows: Row[] = [];
  for (const p of parts) {
    const lines = p.value.replace(/\n$/, '').split('\n');
    const kind = p.added ? '+' : p.removed ? '-' : ' ';
    for (const text of lines) rows.push({ kind, text });
  }

  const stats: DiffStats = { added: 0, removed: 0, hunks: 0 };
  const show = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.kind === ' ') return;
    if (r.kind === '+') stats.added++;
    else stats.removed++;
    for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) {
      show[j] = true;
    }
  });

  const out: string[] = [];
  let i = 0;
  let lastShown = -2;
  while (i < rows.length) {
    if (!show[i]) {
      i++;
      continue;
    }
    if (i !== lastShown + 1) {
      stats.hunks++;
      out.push(style.dim(`@@ line ${i + 1} @@`));
    }
    // A run of removed lines followed by the same number of added lines:
    // show them as modified lines with word highlights.
    let r = i;
    while (r < rows.length && rows[r]!.kind === '-') r++;
    let a = r;
    while (a < rows.length && rows[a]!.kind === '+') a++;
    const removedN = r - i;
    const addedN = a - r;
    if (removedN > 0 && removedN === addedN) {
      const pairs = Array.from({ length: removedN }, (_, k) =>
        wordPair(rows[i + k]!.text, rows[r + k]!.text, style),
      );
      for (const [b] of pairs) out.push(style.removed(`- ${b}`));
      for (const [, n] of pairs) out.push(style.added(`+ ${n}`));
      lastShown = a - 1;
      i = a;
      continue;
    }
    const row = rows[i]!;
    const text = clip(row.text);
    out.push(
      row.kind === '-'
        ? style.removed(`- ${text}`)
        : row.kind === '+'
          ? style.added(`+ ${text}`)
          : style.dim(`  ${text}`),
    );
    lastShown = i;
    i++;
  }
  return { lines: out, stats };
}
