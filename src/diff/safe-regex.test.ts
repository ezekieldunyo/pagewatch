import { afterAll, describe, expect, it } from 'vitest';
import { RegexRunner, RegexTimeout, validatePattern } from './safe-regex.js';

describe('validatePattern', () => {
  it.each([
    ['plain text', 'Deal of the day:.*', null],
    ['too long', 'a'.repeat(201), /longer than 200/],
    ['exactly 200 is fine', 'a'.repeat(200), null],
    ['does not compile', '(unclosed', /invalid regex/],
    ['empty', '', /empty/],
    ['matches empty text', 'x*', /matches empty text/],
  ])('%s', (_name, pattern, expected) => {
    const problem = validatePattern(pattern);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe('RegexRunner', () => {
  const runner = new RegexRunner(100);
  afterAll(() => runner.close());

  it('removes every match, case-insensitively, across lines', async () => {
    const out = await runner.apply('Visitors: 123\nBody\nvisitors: 456', ['^visitors: \\d+$']);
    expect(out).toBe('\nBody\n');
  });

  it('returns the text unchanged with no patterns', async () => {
    expect(await runner.apply('same', [])).toBe('same');
  });

  it('stops a catastrophic pattern like (a+)+$ instead of hanging', async () => {
    const evil = `${'a'.repeat(40)}!`;
    const started = Date.now();
    await expect(runner.apply(evil, ['(a+)+$'])).rejects.toBeInstanceOf(RegexTimeout);
    // Bounded by the time limit, not by the regex (which would take hours).
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('keeps working after a timeout', async () => {
    await expect(runner.apply(`${'a'.repeat(40)}!`, ['(a+)+$'])).rejects.toBeInstanceOf(
      RegexTimeout,
    );
    expect(await runner.apply('keep this, drop that', [', drop that'])).toBe('keep this');
  });

  it('runs requests one at a time even when called concurrently', async () => {
    const results = await Promise.all([
      runner.apply('a1', ['1']),
      runner.apply('b2', ['2']),
      runner.apply('c3', ['3']),
    ]);
    expect(results).toEqual(['a', 'b', 'c']);
  });
});
