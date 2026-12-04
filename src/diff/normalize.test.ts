import { describe, expect, it } from 'vitest';
import {
  loadBoilerplate,
  maskVolatile,
  normalize,
  normalizeWhitespace,
  removeBoilerplate,
  splitBlocks,
  stripTrackingParams,
} from './normalize.js';

describe('normalizeWhitespace', () => {
  it.each([
    ['CRLF and CR', 'a\r\nb\rc', 'a\nb\nc'],
    ['trailing spaces', 'a  \nb\t', 'a\nb'],
    ['runs of blank lines', 'a\n\n\n\n\nb', 'a\n\nb'],
    ['inner runs of spaces', 'a    b', 'a b'],
    ['non-breaking and zero-width spaces', 'a\u00a0b\u200bc', 'a bc'],
    ['* bullets', '* one\n* two', '- one\n- two'],
    ['+ bullets, nested', '+ one\n  + two', '- one\n  - two'],
    ['1) ordered markers', '1) one\n2) two', '1. one\n2. two'],
    ['__bold__', 'a __b c__ d', 'a **b c** d'],
    ['_em_', 'an _emphasis_ here', 'an *emphasis* here'],
    ['snake_case is left alone', 'use max_age_ms here', 'use max_age_ms here'],
    ['leading/trailing blank lines', '\n\n# T\n\n', '# T'],
  ])('%s', (_name, input, expected) => {
    expect(normalizeWhitespace(input)).toBe(expected);
  });
});

describe('stripTrackingParams', () => {
  it.each([
    ['utm_*', 'https://a.com/x?utm_source=b&utm_medium=c', 'https://a.com/x'],
    [
      'keeps real params',
      'https://a.com/s?q=cats&utm_campaign=x&page=2',
      'https://a.com/s?q=cats&page=2',
    ],
    ['fbclid and gclid', 'https://a.com/?fbclid=1&gclid=2', 'https://a.com/'],
    ['ref', '[x](https://a.com/post?ref=sidebar)', '[x](https://a.com/post)'],
    ['session ids', 'https://a.com/p?sessionid=abc&id=7', 'https://a.com/p?id=7'],
    ['jsessionid path param', 'https://a.com/p;jsessionid=ABC123?x=1', 'https://a.com/p?x=1'],
    ['bare origin stays bare', 'see https://a.com?utm_source=x now', 'see https://a.com now'],
    ['fragment kept', 'https://a.com/d?utm_x=1#install', 'https://a.com/d#install'],
    ['not a URL', 'mailto:me@a.com?ref=x', 'mailto:me@a.com?ref=x'],
  ])('%s', (_name, input, expected) => {
    expect(stripTrackingParams(input)).toBe(expected);
  });
});

describe('maskVolatile', () => {
  it.each([
    ['ISO datetime', 'at 2026-03-03T12:00:00Z ok', 'at {datetime} ok'],
    ['ISO date', 'on 2026-03-03.', 'on {date}.'],
    ['long date', 'Updated March 3, 2026', 'Updated {date}'],
    ['short month', 'Mar 3rd 2026', '{date}'],
    ['day first', '3 March 2026', '{date}'],
    ['slash date', 'due 03/04/2026', 'due {date}'],
    ['12h time with zone', 'at 12:04 PM UTC', 'at {time}'],
    ['24h time', 'built 23:59:01', 'built {time}'],
    ['relative', 'Posted 3 hours ago by Dana', 'Posted {ago} by Dana'],
    ['relative, word', 'a minute ago', '{ago}'],
    ['just now', 'edited just now', 'edited {ago}'],
    ['copyright', '© 2025 Acme', '© {year} Acme'],
    ['copyright range', 'Copyright 2019–2026', 'Copyright {year}'],
    ['uuid', 'id 3f9a2c1e-8b7d-4e2a-9c1f-0a6b5d4e3c21', 'id {id}'],
    ['long hex', 'commit a8f3c9d2e1b04f6a9c7d', 'commit {id}'],
    ['csrf-ish token', 'token=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5', 'token={token}'],
  ])('masks %s', (_name, input, expected) => {
    expect(maskVolatile(input)).toBe(expected);
  });

  it.each([
    ['prices', '$29/month, $1,090/year'],
    ['version numbers', 'v2.3.0 and 1.2.10'],
    ['plain years in prose', 'Founded in 2019'],
    ['short hex-looking words', 'deadbeef cafe'],
    ['long hyphenated slugs', 'https://a.com/how-we-cut-our-crawl-costs-in-half-2026'],
    ['aspect ratios', '16:9 video'],
  ])('leaves %s alone', (_name, input) => {
    expect(maskVolatile(input)).toBe(input);
  });
});

describe('splitBlocks', () => {
  it('splits headings, paragraphs, list items and table rows, tracking sections', () => {
    const md = [
      '# Title',
      '',
      'Intro line one',
      'continues here.',
      '',
      '## Plans',
      '',
      '- Starter',
      '  with a wrapped line',
      '- Team',
      '',
      '| A | B |',
      '| --- | --- |',
      '|1|2|',
    ].join('\n');
    expect(splitBlocks(md)).toEqual([
      { kind: 'heading', text: '# Title', section: 'Title', level: 1 },
      { kind: 'paragraph', text: 'Intro line one continues here.', section: 'Title' },
      { kind: 'heading', text: '## Plans', section: 'Plans', level: 2 },
      { kind: 'list-item', text: '- Starter with a wrapped line', section: 'Plans' },
      { kind: 'list-item', text: '- Team', section: 'Plans' },
      { kind: 'table-row', text: '| A | B |', section: 'Plans' },
      { kind: 'table-row', text: '| 1 | 2 |', section: 'Plans' },
    ]);
  });

  it('keeps fenced code blocks whole, blank lines included', () => {
    const md = '```sh\ncurl x\n\ncurl y\n```\n\nafter';
    expect(splitBlocks(md).map((b) => b.kind)).toEqual(['code', 'paragraph']);
    expect(splitBlocks(md)[0]!.text).toBe('```sh\ncurl x\n\ncurl y\n```');
  });
});

describe('removeBoilerplate', () => {
  const rules = loadBoilerplate();

  it('drops cookie, newsletter and ad blocks', () => {
    const blocks = splitBlocks(
      [
        'Real content.',
        '',
        'We use cookies to improve your experience.',
        '',
        '- Accept all cookies',
        '',
        'Subscribe to our newsletter for updates.',
        '',
        'Advertisement: buy things',
      ].join('\n'),
    );
    expect(removeBoilerplate(blocks, rules).map((b) => b.text)).toEqual(['Real content.']);
  });

  it('drops a whole "Related articles" section, up to the next same-level heading', () => {
    const blocks = splitBlocks(
      '## Body\n\nText\n\n## Related articles\n\n- [A](x)\n\n### Sub\n\nmore\n\n## Comments\n\nHi',
    );
    expect(removeBoilerplate(blocks, rules).map((b) => b.text)).toEqual([
      '## Body',
      'Text',
      '## Comments',
      'Hi',
    ]);
  });

  it('does not drop content that only mentions cookies in passing', () => {
    const blocks = splitBlocks('Our cookie recipe uses brown butter.');
    expect(removeBoilerplate(blocks, rules)).toHaveLength(1);
  });
});

describe('normalize', () => {
  it('runs the full pipeline', () => {
    const md =
      '# Pricing\r\n\r\nLast updated: March 3, 2026\r\n\r\n* $29/month — [details](https://a.com/p?utm_source=x)\r\n\r\nWe use cookies.\r\n';
    expect(normalize(md).text).toBe(
      '# Pricing\n\nLast updated: {date}\n\n- $29/month — [details](https://a.com/p)',
    );
  });

  it('gives the same text for noisy variants of a page', () => {
    const a = 'Posted 2 hours ago\n\n* Item one\n* Item two\n\n© 2025 Acme';
    const b =
      'Posted 9 hours ago\n\n- Item one\n- Item  two\n\n\n© 2026 Acme\n\nAccept all cookies';
    expect(normalize(a).text).toBe(normalize(b).text);
  });
});
