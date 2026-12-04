/**
 * Normalization with a watch's own ignore patterns (pipeline step 3).
 * If the patterns time out, both snapshots are normalized without them, so a
 * comparison never mixes "with patterns" and "without patterns" text.
 */
import { finishNormalize, prepareText, type Normalized } from './normalize.js';
import { RegexTimeout, type RegexRunner } from './safe-regex.js';

export type WatchNormalized = { normalized: Normalized; ignoreSkipped: boolean };

export async function normalizeForWatch(
  markdown: string,
  patterns: string[],
  runner: RegexRunner,
): Promise<WatchNormalized> {
  const prepared = prepareText(markdown);
  if (patterns.length === 0) return { normalized: finishNormalize(prepared), ignoreSkipped: false };
  try {
    return {
      normalized: finishNormalize(await runner.apply(prepared, patterns)),
      ignoreSkipped: false,
    };
  } catch (err) {
    if (!(err instanceof RegexTimeout)) throw err;
    return { normalized: finishNormalize(prepared), ignoreSkipped: true };
  }
}

export type NormalizedPair = {
  previous: Normalized;
  current: Normalized;
  ignoreSkipped: boolean;
};

export async function normalizePairForWatch(
  previousMarkdown: string,
  currentMarkdown: string,
  patterns: string[],
  runner: RegexRunner,
): Promise<NormalizedPair> {
  const previous = await normalizeForWatch(previousMarkdown, patterns, runner);
  const current = await normalizeForWatch(currentMarkdown, patterns, runner);
  if (!previous.ignoreSkipped && !current.ignoreSkipped) {
    return { previous: previous.normalized, current: current.normalized, ignoreSkipped: false };
  }
  // At least one side timed out: compare both without the patterns.
  return {
    previous: finishNormalize(prepareText(previousMarkdown)),
    current: finishNormalize(prepareText(currentMarkdown)),
    ignoreSkipped: true,
  };
}
