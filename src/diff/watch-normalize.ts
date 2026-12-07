/**
 * Normalization with a watch's own ignore patterns (pipeline step 3).
 * If the patterns time out, both snapshots are normalized without them, so a
 * comparison never mixes "with patterns" and "without patterns" text.
 */
import {
  CURRENT_RULES,
  finishNormalize,
  prepareText,
  type Normalized,
  type RulesVersion,
} from './normalize.js';
import { RegexTimeout, type RegexRunner } from './safe-regex.js';

export type WatchNormalized = { normalized: Normalized; ignoreSkipped: boolean };

export async function normalizeForWatch(
  markdown: string,
  patterns: string[],
  runner: RegexRunner,
  rules: RulesVersion = CURRENT_RULES,
): Promise<WatchNormalized> {
  const prepared = prepareText(markdown);
  if (patterns.length === 0) {
    return { normalized: finishNormalize(prepared, undefined, rules), ignoreSkipped: false };
  }
  try {
    return {
      normalized: finishNormalize(await runner.apply(prepared, patterns), undefined, rules),
      ignoreSkipped: false,
    };
  } catch (err) {
    if (!(err instanceof RegexTimeout)) throw err;
    return { normalized: finishNormalize(prepared, undefined, rules), ignoreSkipped: true };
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
  rules: RulesVersion = CURRENT_RULES,
): Promise<NormalizedPair> {
  const previous = await normalizeForWatch(previousMarkdown, patterns, runner, rules);
  const current = await normalizeForWatch(currentMarkdown, patterns, runner, rules);
  if (!previous.ignoreSkipped && !current.ignoreSkipped) {
    return { previous: previous.normalized, current: current.normalized, ignoreSkipped: false };
  }
  // At least one side timed out: compare both without the patterns.
  return {
    previous: finishNormalize(prepareText(previousMarkdown), undefined, rules),
    current: finishNormalize(prepareText(currentMarkdown), undefined, rules),
    ignoreSkipped: true,
  };
}
