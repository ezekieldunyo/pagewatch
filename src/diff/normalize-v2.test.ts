/**
 * Rules v2: counters, compact relative times, rotating link lists and list
 * order. Built from the noise found on day 6 (the old held-out pages, now
 * "dev set 2"); the guards below are what they must NOT hide.
 */
import { describe, expect, it } from 'vitest';
import {
  collapseLinkList,
  CURRENT_RULES,
  maskCompactTimes,
  maskCounters,
  normalize,
  sortListRuns,
  splitBlocks,
} from './normalize.js';

describe('maskCounters', () => {
  it.each([
    ['1,204,118 Recent downloads', '{count} Recent downloads'],
    ['9,871,002 Downloads all time', '{count} Downloads all time'],
    [
      '([comments: 10](https://x.example/a#Comments))',
      '([comments: {count}](https://x.example/a#Comments))',
    ],
    ['1,402 reviews', '{count} reviews'],
    ['Number of 5 star reviews 1288', 'Number of {count} star reviews {count}'],
    ['3.4K followers', '{count} followers'],
    ['1402', '{count}'],
    ['(3,286)', '{count}'],
  ])('%s', (input, expected) => {
    expect(maskCounters(input)).toBe(expected);
  });

  it.each([
    ['a price', 'Sale price $31.41'],
    ['a price per seat', 'Team plan: $12 per seat'],
    ['stock left', 'Only 9 left in stock'],
    ['a version', 'Latest release: v1.0.228'],
    ['a year in a sentence', 'Founded in 2009 in Berlin'],
    ['seats', '12 seats remaining'],
    ['a required version', 'Requires version 2 or later.'],
    ['a version label', 'Version: 1.4.2'],
    ['a numbered post', 'See post 3 for details'],
  ])('leaves %s alone', (_name, input) => {
    expect(maskCounters(input)).toBe(input);
  });
});

describe('maskCompactTimes', () => {
  it.each([
    [
      'link text',
      '[**Project**](https://s.example/@p)•[2d](https://s.example/@p/1)',
      '[**Project**](https://s.example/@p)•[{ago}](https://s.example/@p/1)',
    ],
    ['after ·', '**dana** · 5h Anyone tried it?', '**dana** · {ago} Anyone tried it?'],
    ['after |', 'posted | 1mo', 'posted | {ago}'],
    ['before ago', 'edited 45m ago', 'edited {ago}'],
    ['the whole block', '3w', '{ago}'],
  ])('masks %s', (_name, input, expected) => {
    expect(maskCompactTimes(input)).toBe(expected);
  });

  it.each([
    ['a length', 'Braided cable, 3m long'],
    ['upper case', 'Supports 2D and 4K output'],
    ['a model number', 'Model X 5h-200 battery'],
    ['a number in a sentence', 'It takes 2d6 damage'],
  ])('leaves %s alone', (_name, input) => {
    expect(maskCompactTimes(input)).toBe(input);
  });
});

describe('collapseLinkList', () => {
  const tags =
    'On [python 210](https://b.example/tags/python/) [css 31](https://b.example/tags/css/) ' +
    '[testing 57](https://b.example/tags/testing/) [...](https://b.example/tags/)';

  it('turns a line of tag links into one placeholder for that section', () => {
    expect(collapseLinkList(tags)).toBe('{link list: b.example/tags/}');
  });

  it('keeps a list marker', () => {
    expect(collapseLinkList(`- ${tags}`)).toBe('- {link list: b.example/tags/}');
  });

  it.each([
    ['two links', 'See [a](https://b.example/t/a) and [b](https://b.example/t/b)'],
    [
      'links to different sections',
      '[a](https://b.example/tags/a) [b](https://b.example/authors/b) [c](https://b.example/tags/c)',
    ],
    [
      'links to different sites',
      '[a](https://a.example/tags/a) [b](https://b.example/tags/b) [c](https://a.example/tags/c)',
    ],
    [
      'a sentence around the links',
      'The release notes are in [a](https://b.example/d/a), [b](https://b.example/d/b) and [c](https://b.example/d/c) now.',
    ],
    [
      'long link texts (headlines)',
      '[Hardening system-call dispatch for everyone](https://n.example/Articles/1/) [Asymmetric cryptography is feeling the squeeze](https://n.example/Articles/2/) [Five more stable kernel updates this week](https://n.example/Articles/3/)',
    ],
    [
      'links to the site root',
      '[a](https://b.example/) [b](https://b.example/) [c](https://b.example/)',
    ],
  ])('leaves %s alone', (_name, input) => {
    expect(collapseLinkList(input)).toBe(input);
  });
});

describe('sortListRuns', () => {
  const blocks = (md: string) => splitBlocks(md);

  it('sorts a run of unordered items', () => {
    const out = sortListRuns(blocks('- b\n- c\n- a'));
    expect(out.map((b) => b.text)).toEqual(['- a', '- b', '- c']);
  });

  it('keeps numbered lists, and does not sort across other blocks or sections', () => {
    const out = sortListRuns(blocks('1. b\n2. a\n\n- z\n- y\n\npara\n\n- d\n- c\n\n## S\n\n- x'));
    expect(out.map((b) => b.text)).toEqual([
      '1. b',
      '2. a',
      '- y',
      '- z',
      'para',
      '- c',
      '- d',
      '## S',
      '- x',
    ]);
  });
});

describe('rules versions', () => {
  const page = [
    '# Pkg',
    '',
    '1,204 Recent downloads',
    '',
    '- [#b](https://p.example/keywords/b)',
    '- [#a](https://p.example/keywords/a)',
    '',
    '[**P**](https://s.example/@p)•[2d](https://s.example/@p/1)',
  ].join('\n');

  it('runs every v2 step in the current rules (v3 builds on v2)', () => {
    expect(CURRENT_RULES).toBe('v3');
    // This page has no countdowns, participants or listing counts.
    expect(normalize(page).text).toBe(normalize(page, undefined, 'v2').text);
  });

  it('v1 is the day-3 pipeline: none of the v2 steps run', () => {
    const v1 = normalize(page, undefined, 'v1').text;
    expect(v1).toContain('1,204 Recent downloads');
    expect(v1).toContain('[2d]');
    expect(v1.indexOf('#b')).toBeLessThan(v1.indexOf('#a'));
  });

  it('v2 masks counters and times and sorts the list', () => {
    const v2 = normalize(page, undefined, 'v2').text;
    expect(v2).toContain('{count} Recent downloads');
    expect(v2).toContain('[{ago}]');
    expect(v2.indexOf('#a')).toBeLessThan(v2.indexOf('#b'));
  });
});
