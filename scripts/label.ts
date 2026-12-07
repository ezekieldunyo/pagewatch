/**
 * `pnpm bench:label`: label the benchmark's snapshot pairs by hand, blind to
 * Pagewatch's detector (which hasn't run on them yet).
 *
 * One pair at a time: a plain before/after diff with the changed words
 * highlighted, then one question. Answers are saved after each pair, so you
 * can quit (q, Ctrl+C or Ctrl+D) and resume any time; new pairs appear as
 * rounds finish.
 * Byte-identical pairs are skipped: nothing changed, so no label is needed.
 *
 *   pnpm bench:label            label what's left
 *   pnpm bench:label --redo     go through every pair again, showing your answer
 */
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';
import { ask } from '../src/bench/prompt.js';
import { LABELS, LabelStore, QUESTION, unlabelled, type Label } from '../src/bench/labels.js';
import { buildPairs, type Pair } from '../src/bench/pairs.js';
import { latestResultsPath, labelsPath, snapshotsRoot } from '../src/bench/paths.js';
import type { ResultsFile } from '../src/bench/results.js';
import { FileSnapshotStore } from '../src/bench/snapshot-files.js';
import { ANSI, renderDiff } from '../src/bench/textdiff.js';

const resultsPath = latestResultsPath();
if (!resultsPath) {
  console.log('No benchmark results yet. Run `pnpm bench:run collect` first.');
  process.exit(0);
}
const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as ResultsFile;
const pairs = buildPairs(results.fetches).sort((a, b) => a.to.at.localeCompare(b.to.at));
const store = new LabelStore(labelsPath(results.runId), results.runId);
const files = new FileSnapshotStore(snapshotsRoot(results.runId));
const redo = process.argv.includes('--redo');

const identical = pairs.filter((p) => p.identical).length;
const todo = redo ? pairs.filter((p) => !p.identical) : unlabelled(pairs, store);
const labelled = pairs.filter((p) => !p.identical).length - unlabelled(pairs, store).length;

console.log(`Run ${results.runId}: ${pairs.length} pairs so far.`);
console.log(`  ${identical} byte-identical (skipped, no label needed)`);
console.log(`  ${labelled} already labelled, ${todo.length} to go${redo ? ' (redo mode)' : ''}`);
if (todo.length === 0) {
  console.log('\nNothing to label right now. More pairs appear after each round.');
  process.exit(0);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const KEYS: Record<string, Label> = { r: 'real', n: 'noise', u: 'unsure' };
const pageSize = Math.max(10, (process.stdout.rows ?? 30) - 10);

function header(
  p: Pair,
  i: number,
  total: number,
  stats: { added: number; removed: number; hunks: number },
) {
  console.clear();
  console.log(`Pair ${i + 1}/${total}   [${p.category}]   ${p.url}`);
  console.log(
    `Before: round ${p.from.round} (${p.from.at})   After: round ${p.to.round} (${p.to.at})`,
  );
  console.log(`+${stats.added} / -${stats.removed} lines in ${stats.hunks} place(s)`);
  if (redo) console.log(`Your earlier answer: ${store.get(p)?.label ?? 'none'}`);
  console.log('─'.repeat(Math.min(process.stdout.columns ?? 80, 100)));
}

let quit = false;
let interrupted = false;
for (let i = 0; i < todo.length && !quit; i++) {
  const p = todo[i]!;
  const { lines, stats } = renderDiff(files.read(p.from.file), files.read(p.to.file), ANSI);
  header(p, i, todo.length, stats);
  let shown = 0;
  const showMore = (all = false) => {
    const end = all ? lines.length : Math.min(lines.length, shown + pageSize);
    for (; shown < end; shown++) console.log(lines[shown]);
    if (lines.length === 0) console.log('(only whitespace or line endings differ)');
  };
  showMore();

  for (;;) {
    const more =
      shown < lines.length
        ? `Enter = more diff (${lines.length - shown} lines left), a = all, `
        : '';
    const reply = await ask(
      rl,
      `\n${QUESTION}\n  r = real change   n = noise   u = unsure\n  ${more}f = file paths, q = save and quit\n> `,
    );
    if (reply === null) {
      // Ctrl+C / Ctrl+D: same as q. Every earlier answer is already on disk.
      quit = interrupted = true;
      break;
    }
    const answer = reply.trim().toLowerCase();
    if (answer === '' && shown < lines.length) showMore();
    else if (answer === 'a') showMore(true);
    else if (answer === 'f') {
      console.log(`  before: ${files.root}/${p.from.file}\n  after:  ${files.root}/${p.to.file}`);
    } else if (answer === 'q') {
      quit = true;
      break;
    } else if (answer in KEYS) {
      store.set(p, KEYS[answer]!);
      break;
    } else console.log(`  Please answer ${LABELS.map((l) => l[0]).join(', ')}, or q to quit.`);
  }
}
rl.close();

const left = unlabelled(pairs, store).length;
if (interrupted) console.log('\nStopped. The pair on screen was not labelled.');
console.log(
  left === 0
    ? '\nAll current pairs are labelled. Saved. Run `pnpm bench:detect` once every round is in.'
    : `\nSaved. ${left} pair(s) left; run \`pnpm bench:label\` again to continue.`,
);
