import { describe, expect, it } from 'vitest';
import {
  loadBoilerplate,
  footerStart,
  MAX_BOILERPLATE_BLOCK_CHARS,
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
    [
      'ISO datetime after "last updated"',
      'Last updated 2026-03-03T12:00:00Z ok',
      'Last updated {datetime} ok',
    ],
    ['ISO date after "modified on"', 'Page modified on 2026-03-03.', 'Page modified on {date}.'],
    ['long date after "Last updated:"', 'Last updated: March 3, 2026', 'Last updated: {date}'],
    ['short month after "Published"', 'Published Mar 3rd 2026', 'Published {date}'],
    ['day first after "Posted on"', 'Posted on 3 March 2026', 'Posted on {date}'],
    ['slash date after "as of"', 'Prices as of 03/04/2026', 'Prices as of {date}'],
    ['time after "Generated at"', 'Generated at 12:04 PM UTC', 'Generated at {time}'],
    [
      'date and time after one label',
      'Last-modified: Dec 3, 2026 at 23:59',
      'Last-modified: {date} at {time}',
    ],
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
    ['a deadline', 'Deadline for early-bird tickets: December 5, 2026.'],
    ['a month-day date in content', 'Doors open Dec 5 at 6:00 PM'],
    ['an ISO date in a table row', '| v2.3.0 | 2026-02-20 | Added streaming |'],
    ['a slash date in content', 'Payment due 03/04/2026'],
    [
      'a date after a label in an earlier sentence',
      'Last updated in May. The sale ends June 1, 2026.',
    ],
  ])('leaves %s alone', (_name, input) => {
    expect(maskVolatile(input)).toBe(input);
  });

  it('masks every date and time in a footer block', () => {
    expect(maskVolatile('Acme Events · Berlin · December 3, 2026', { footer: true })).toBe(
      'Acme Events · Berlin · {date}',
    );
  });

  it('treats copyright lines as footers', () => {
    expect(maskVolatile('© 2026 Acme. Rendered for you on Dec 3, 14:02')).toBe(
      '© {year} Acme. Rendered for you on {date}, {time}',
    );
    expect(maskVolatile('All rights reserved. Updated 2026-03-01')).toBe(
      'All rights reserved. Updated {date}',
    );
  });
});

describe('footerStart', () => {
  const start = (md: string) => footerStart(splitBlocks(md));

  it('is the short tail after the last thematic break', () => {
    expect(start('# A\n\nbody\n\n---\n\nAcme GmbH · Dec 3, 2026')).toBe(3);
  });

  it('is absent without a break, with a heading after it, or with a long tail', () => {
    expect(start('# A\n\nbody\n\nAcme GmbH')).toBe(3);
    expect(start('# A\n\n---\n\n## Next\n\ntext')).toBe(4);
    expect(start('# A\n\n---\n\na\n\nb\n\nc\n\nd')).toBe(6);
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

  it('keeps a long paragraph even when it contains banner wording', () => {
    const long =
      'Many European sites show a banner that blocks the page until you click accept all cookies. ' +
      'A naive crawler stores the banner instead of the article, so we dismiss consent dialogs ' +
      'before capturing the page and keep a list of the most common banner layouts.';
    expect(long.length).toBeGreaterThan(MAX_BOILERPLATE_BLOCK_CHARS);
    expect(removeBoilerplate(splitBlocks(long), rules)).toHaveLength(1);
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
