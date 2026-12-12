/**
 * Normalization with a watch's own settings: its ignore patterns (pipeline
 * step 3) and whether countdowns are masked. If the patterns time out, both
 * snapshots are normalized without them, so a comparison never mixes "with
 * patterns" and "without patterns" text.
 */
import {
  CURRENT_RULES,
  finishNormalize,
  prepareText,
  type Normalized,
  type NormalizeOptions,
  type RulesVersion,
} from './normalize.js';
import { RegexTimeout, type RegexRunner } from './safe-regex.js';

export type WatchNormalized = { normalized: Normalized; ignoreSkipped: boolean };

export async function normalizeForWatch(
  markdown: string,
  patterns: string[],
  runner: RegexRunner,
  rules: RulesVersion = CURRENT_RULES,
  opts: NormalizeOptions = {},
): Promise<WatchNormalized> {
  const prepared = prepareText(markdown);
  const finish = (text: string) => finishNormalize(text, undefined, rules, opts);
  if (patterns.length === 0) {
    return { normalized: finish(prepared), ignoreSkipped: false };
  }
  try {
    return { normalized: finish(await runner.apply(prepared, patterns)), ignoreSkipped: false };
  } catch (err) {
    if (!(err instanceof RegexTimeout)) throw err;
    return { normalized: finish(prepared), ignoreSkipped: true };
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
  opts: NormalizeOptions = {},
): Promise<NormalizedPair> {
  const previous = await normalizeForWatch(previousMarkdown, patterns, runner, rules, opts);
  const current = await normalizeForWatch(currentMarkdown, patterns, runner, rules, opts);
  if (!previous.ignoreSkipped && !current.ignoreSkipped) {
    return { previous: previous.normalized, current: current.normalized, ignoreSkipped: false };
  }
  // At least one side timed out: compare both without the patterns.
  return {
    previous: finishNormalize(prepareText(previousMarkdown), undefined, rules, opts),
    current: finishNormalize(prepareText(currentMarkdown), undefined, rules, opts),
    ignoreSkipped: true,
  };
}
