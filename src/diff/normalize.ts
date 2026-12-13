/**
 * Markdown normalization: turn a snapshot into the text we compare, so noise
 * (formatting, tracking params, timestamps, cookie banners, rotating blocks)
 * doesn't count as a change.
 *
 * Pipeline, each step exported and tested on its own:
 *   1. normalizeWhitespace   line endings, spaces, list markers, emphasis
 *   2. stripTrackingParams   utm_*, fbclid, gclid, ref, session IDs, ...
 *   3. (ignore patterns)     per-watch regexes, applied by the caller
 *   4. splitBlocks           headings, paragraphs, list items, table rows
 *   5. maskVolatile          per block: "3 hours ago", copyright years, IDs,
 *                            tokens; dates and times only after a volatile
 *                            label ("Last updated", "Published") or in a footer
 *   6. removeBoilerplate     drop short matching blocks and whole sections
 *
 * Rules v2 (2026-12-07) adds, per block, after step 5:
 *   maskCounters         "1,204 downloads", "comments: 14", a bare "1402"
 *   maskCompactTimes     "[2d](...)", "· 5h", "45m ago"
 *   collapseLinkList     a rotating line of 3+ short links into one section
 *                        of a site (a tag cloud)
 * and, after step 6:
 *   sortListRuns         unordered list items compared as a set, not in order
 *
 * Rules v3 (2026-12-12) adds, per block, after the v2 steps:
 *   maskParticipantCounts  "1,204 participants", "Attendees: 88"
 *   maskListingCounts      "Showing 1-20 of 345 hackathons"
 *   maskCountdowns         "12 days left", "ends in 3 days" (per watch, on by
 *                          default: `countdowns: false` keeps every tick)
 * v3 also guards churn suppression (src/diff/churn.ts): a changed date or an
 * added/removed item is never hidden as noise.
 *
 * `rules: 'v1'` and `'v2'` give the older pipelines without the later steps,
 * so the benchmark can replay each version on the same snapshots.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const RULES_VERSIONS = ['v1', 'v2', 'v3'] as const;
export type RulesVersion = (typeof RULES_VERSIONS)[number];
/** The rules the app uses. */
export const CURRENT_RULES: RulesVersion = 'v3';

/** Per-watch normalization settings. */
export type NormalizeOptions = {
  /** v3: mask countdowns like "12 days left" (default true). */
  countdowns?: boolean;
};

// --- 1. whitespace and Markdown formatting -----------------------------------

export function normalizeWhitespace(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\t/g, '  ')
    .split('\n')
    .map((line) => {
      let l = line.trimEnd();
      // Same list, different marker: `* x`, `+ x` and `- x` are one thing.
      l = l.replace(/^(\s*)[*+]\s+/, '$1- ');
      l = l.replace(/^(\s*)(\d+)[.)]\s+/, '$1$2. ');
      // Collapse runs of spaces after the indentation.
      l = l.replace(
        /^(\s*)(.*)$/,
        (_m, indent: string, rest: string) => indent + rest.replace(/ {2,}/g, ' '),
      );
      // `__bold__` -> `**bold**`, `_em_` -> `*em*` (not inside snake_case words).
      l = l.replace(/__(\S(?:.*?\S)?)__/g, '**$1**');
      l = l.replace(/(^|[\s(])_(\S(?:[^_\n]*?\S)?)_(?=[\s).,!?:;]|$)/g, '$1*$2*');
      return l;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// --- 2. tracking parameters --------------------------------------------------

const TRACKING_PARAM =
  /^(utm_\w+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|yclid|mc_cid|mc_eid|igshid|_ga|_gl|_hsenc|_hsmi|mkt_tok|ref|ref_src|ref_url|source|src|sessionid|session_id|sid|jsessionid|phpsessid)$/i;

const URL_IN_TEXT = /https?:\/\/[^\s)<>\]"'`]+/g;

/** Remove tracking and session parameters from every URL in the text. */
export function stripTrackingParams(markdown: string): string {
  return markdown.replace(URL_IN_TEXT, (raw) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return raw;
    }
    url.pathname = url.pathname.replace(/;jsessionid=[^/;]*/i, '');
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
    }
    let out = url.href;
    // URL.href adds a trailing slash to bare origins; keep the author's form.
    if (!raw.split(/[?#]/)[0]!.endsWith('/') && url.pathname === '/' && !url.search && !url.hash) {
      out = out.slice(0, -1);
    }
    return out;
  });
}

// --- 4. volatile tokens ------------------------------------------------------

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

/**
 * Masked everywhere: these are noise wherever they appear.
 * Order matters: longer, more specific forms first.
 */
const ALWAYS_VOLATILE: [RegExp, string][] = [
  // 3 hours ago, a minute ago, just now
  [
    /\b(?:\d+|an?|one)\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago\b/gi,
    '{ago}',
  ],
  [/\bjust now\b/gi, '{ago}'],
  // © 2025, (c) 2019-2026, Copyright 2026
  [/(©|\(c\)|copyright)\s*\d{4}(?:\s*[-–]\s*\d{4})?/gi, '$1 {year}'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '{id}'],
  [/\b[0-9a-f]{16,}\b/gi, '{id}'],
  // CSRF/session-looking tokens: 24+ word chars mixing letters and digits.
  [/\b(?=\w*\d)(?=\w*[a-z])\w{24,}\b/gi, '{token}'],
];

/**
 * Dates and times. Masked only in a volatile context (see below): a deadline,
 * an event date or an opening time in normal content is a real change.
 */
const DATES_AND_TIMES: [RegExp, string][] = [
  // 2026-03-03T12:00:00Z, 2026-03-03 12:00
  [
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
    '{datetime}',
  ],
  [/\b\d{4}-\d{2}-\d{2}\b/g, '{date}'],
  // March 3, 2026 / Mar 3rd 2026 / 3 March 2026 / Dec 5
  [new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, 'gi'), '{date}'],
  [new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+\\d{4})?\\b`, 'gi'), '{date}'],
  // 03/03/2026, 3/3/26 (slashes only: dotted forms look like version numbers)
  [/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '{date}'],
  // 12:04, 12:04:33, 12:04 PM UTC
  [/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?(?:\s*(?:UTC|GMT|[A-Z]{2,4}T)\b)?/gi, '{time}'],
];

/**
 * A label that makes the date right after it volatile: "Last updated: ...",
 * "Published on ...", "Posted ...", "Generated at ...". It must end within
 * 25 characters before the date, with no sentence break in between.
 */
const VOLATILE_LABEL = new RegExp(
  '(?:\\blast[\\s-]+(?:updated|modified|edited|changed|reviewed|checked|crawled|refreshed)' +
    '|\\b(?:updated|modified)\\s*(?:on|at|:)' +
    '|\\b(?:published|posted|generated|rendered|retrieved|fetched|cached|built|deployed|refreshed|accessed)' +
    '|\\bas of)[^.!?\\n]{0,25}$',
  'i',
);

/** Blocks whose dates are all volatile: copyright lines and similar footer text. */
const FOOTER_TEXT = /©|\(c\)\s*\d{4}|\bcopyright\b|\ball rights reserved\b/i;

export type MaskOptions = {
  /** Treat every date and time in the text as volatile (footer blocks). */
  footer?: boolean;
};

/**
 * Replace volatile tokens with placeholders. Relative times, copyright years
 * and random IDs are always masked. Dates and times are masked only after a
 * volatile label, or anywhere when `footer` is set or the text is a copyright line.
 */
export function maskVolatile(text: string, opts: MaskOptions = {}): string {
  let out = ALWAYS_VOLATILE.reduce((acc, [re, ph]) => acc.replace(re, ph), text);
  const everywhere = opts.footer === true || FOOTER_TEXT.test(text);
  for (const [re, placeholder] of DATES_AND_TIMES) {
    out = out.replace(re, (match: string, ...rest: unknown[]) => {
      if (everywhere) return placeholder;
      // `rest` ends with (offset, whole string) for regexes without named groups.
      const offset = rest.at(-2) as number;
      const whole = rest.at(-1) as string;
      return VOLATILE_LABEL.test(whole.slice(Math.max(0, offset - 60), offset))
        ? placeholder
        : match;
    });
  }
  return out;
}

// --- v2: counters, compact times, link lists ---------------------------------

/**
 * Nouns for things that are only counted: a change in how many there are is
 * not a change in the page. Deliberately excludes stock, seats, prices, and
 * anything else where the number itself is what a watcher wants.
 */
const COUNT_NOUN =
  '(?:downloads?|installs?|comments?|replies|reply|reviews?|ratings?|results?|followers?|following|' +
  'posts?|toots?|stars?|views?|likes?|favou?rites?|boosts?|reblogs?|reposts?|shares?|' +
  'subscribers?|members?|watchers?|forks?|votes?|upvotes?|points?|visits?|visitors?|' +
  'readers?|answers?|versions?|dependents?)';
/** 7, 1,204, 3.4K. Not after a currency sign or a version-ish "v". */
const COUNT_GUARD = '(?<![\\w$€£¥.,])';
const COUNT_DIGITS = '\\d[\\d,.]*(?:[kKmMbB](?![\\w]))?';
const COUNT_NUM = COUNT_GUARD + COUNT_DIGITS;

/**
 * The same nouns when the number comes after them. "Version" is left out:
 * "version 2" and "Version: 1.4" name a version, they don't count anything.
 */
const COUNT_NOUN_BEFORE = COUNT_NOUN.replace('|versions?', '');

const COUNTERS: [RegExp, string][] = [
  // 1,204 downloads / 9,871,002 Downloads all time / 1,204 recent downloads
  [new RegExp(`${COUNT_NUM}(?=\\s+(?:[A-Za-z]+\\s+)?${COUNT_NOUN}\\b)`, 'gi'), '{count}'],
  // comments: 14 / votes=3
  [new RegExp(`\\b(${COUNT_NOUN_BEFORE})(\\s*[:=]\\s*)${COUNT_NUM}(?![\\w])`, 'gi'), '$1$2{count}'],
  // reviews 1288: without a colon only after a plural ("post 3" can be a name)
  [new RegExp(`\\b(${COUNT_NOUN_BEFORE})(?<=s)(\\s+)${COUNT_NUM}(?![\\w])`, 'gi'), '$1$2{count}'],
];

/** A block that is nothing but a number ("1402", "3.2K"), outside lists of steps. */
const BARE_NUMBER = /^\(?\d[\d,.]*\s?[kKmMbB]?\)?$/;

/** Mask counted quantities. Prices, stock levels and versions are left alone. */
export function maskCounters(text: string): string {
  if (BARE_NUMBER.test(text.trim())) return '{count}';
  return COUNTERS.reduce((acc, [re, ph]) => acc.replace(re, ph), text);
}

const UNIT = '(?:s|m|min|h|hr|d|w|wk|mo|y|yr)';
const COMPACT_TIMES: [RegExp, string][] = [
  // 45m ago, 2h ago
  [new RegExp(`\\b\\d{1,3}\\s?${UNIT}\\s+ago\\b`, 'g'), '{ago}'],
  // a link whose whole text is an age: [2d](https://...)
  [new RegExp(`\\[\\s*\\d{1,3}\\s?${UNIT}\\s*\\]`, 'g'), '[{ago}]'],
  // after a separator: "dana · 5h", "Mastodon • 3d"
  [new RegExp(`([•·|]\\s*)\\d{1,3}\\s?${UNIT}(?![\\w])`, 'g'), '$1{ago}'],
];

/**
 * Mask compact relative times ("2d", "5h", "1mo"). Only where they can't be
 * anything else: as a whole link text, after a • · | separator, before "ago",
 * or as the whole block. "3m long" (a length) is left alone. Lower case only:
 * "2D" and "4K" are not times.
 */
export function maskCompactTimes(text: string): string {
  if (new RegExp(`^\\d{1,3}\\s?${UNIT}$`).test(text.trim())) return '{ago}';
  return COMPACT_TIMES.reduce((acc, [re, ph]) => acc.replace(re, ph), text);
}

const MD_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
/** Text around the links that still counts as "a line of links" ("On", "Tags:"). */
const MAX_LINK_LIST_EXTRA_CHARS = 15;
const MAX_LINK_LIST_AVG_TEXT = 30;
const MIN_LINK_LIST_LINKS = 3;

/**
 * A line of 3+ short links into the same section of one site (e.g. all under
 * `/tags/`), with almost no other text, is a rotating sample like a tag cloud.
 * It becomes one placeholder naming that section, so a different sample of
 * tags is not a change. A list of headlines is one link per item, and a
 * sentence with links has more text, so neither is affected.
 */
export function collapseLinkList(text: string): string {
  const links = [...text.matchAll(MD_LINK)];
  if (links.length < MIN_LINK_LIST_LINKS) return text;
  const extra = text
    .replace(MD_LINK, '')
    .replace(/^(?:-|\d+\.)\s+/, '')
    .replace(/[\s,;|•·/()]+/g, '');
  if (extra.length > MAX_LINK_LIST_EXTRA_CHARS) return text;
  const avg = links.reduce((n, m) => n + m[1]!.length, 0) / links.length;
  if (avg > MAX_LINK_LIST_AVG_TEXT) return text;
  const sections = new Set(
    links.map((m) => {
      try {
        const u = new URL(m[2]!);
        const first = u.pathname.split('/').filter(Boolean)[0];
        return first ? `${u.hostname}/${first}/` : null;
      } catch {
        return null;
      }
    }),
  );
  if (sections.size !== 1 || sections.has(null)) return text;
  const prefix = /^(?:-|\d+\.)\s+/.exec(text)?.[0] ?? '';
  return `${prefix}{link list: ${[...sections][0]}}`;
}

/**
 * Unordered list items are compared as a set: each run of consecutive `- `
 * items in one section is sorted, so the same items in a new order are no
 * change, while an added or removed item still is. Numbered lists keep their
 * order, because there the order is the content (a ranking, steps).
 */
export function sortListRuns(blocks: Block[]): Block[] {
  const out: Block[] = [];
  let run: Block[] = [];
  const flush = () => {
    out.push(...run.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0)));
    run = [];
  };
  for (const b of blocks) {
    const unordered = b.kind === 'list-item' && b.text.startsWith('- ');
    if (unordered && (run.length === 0 || run[0]!.section === b.section)) {
      run.push(b);
      continue;
    }
    flush();
    if (unordered) run.push(b);
    else out.push(b);
  }
  flush();
  return out;
}

/** The v2 per-block steps, in order. Code blocks are left as they are. */
export function applyV2Masks(block: Block): Block {
  if (block.kind === 'code') return block;
  const plain = block.text.replace(/^(?:-|\d+\.)\s+/, '');
  const prefix = block.text.slice(0, block.text.length - plain.length);
  const text = collapseLinkList(prefix + maskCounters(maskCompactTimes(plain)));
  return text === block.text ? block : { ...block, text };
}

// --- v3: countdowns, participant and listing counts ---------------------------

const COUNTDOWN_WORD = '(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?)';
const COUNTDOWN_UNIT = `(?:${COUNTDOWN_WORD}|s|m|h|d|w)`;
const AMOUNT = `(?:\\d{1,4}\\s?${COUNTDOWN_UNIT}|(?:an?|one)\\s+${COUNTDOWN_WORD})`;
/** "12 days", "a week", "2 days, 4 hours", "3d 4h". */
const DURATION = `${AMOUNT}(?:,?\\s+(?:and\\s+)?\\d{1,4}\\s?${COUNTDOWN_UNIT})*`;

const COUNTDOWNS: [RegExp, string][] = [
  // 12 days left / 3 hours remaining / 5 days to go / 3d 4h left
  [new RegExp(`\\b${DURATION}\\s+(?:left|remaining|to go)\\b`, 'gi'), '{countdown}'],
  // ends in 3 days / closes in 12 hours / starts in a week / due in 6 days
  [
    new RegExp(
      `\\b((?:ends?|ending|closes?|closing|starts?|starting|opens?|opening|due|expires?|launch(?:es)?)\\s+in\\s+)${DURATION}\\b`,
      'gi',
    ),
    '$1{countdown}',
  ],
];

/**
 * Mask relative countdowns that change by themselves every day or hour. Only
 * a duration followed by "left/remaining/to go", or after "ends in" and the
 * like. The deadline itself ("Jan 11, 2027"), a duration without those words
 * ("runs for 30 days") and a quantity ("3 seats left") are left alone.
 */
export function maskCountdowns(text: string): string {
  return COUNTDOWNS.reduce((acc, [re, ph]) => acc.replace(re, ph), text);
}

const PARTICIPANT_NOUN = '(?:participants?|attendees?|registrants?|entrants?)';
/** "up to 4 participants" and "max 4 participants" are rules, not counts. */
const NOT_A_LIMIT = '(?<!\\b(?:to|max|maximum|min|minimum|least|most|of)\\.?:?\\s)';

/**
 * Markdown emphasis around the number ("**9948** participants"). The limit
 * check runs before the opening markers, so "up to **4**" stays a limit.
 */
const MD_MARKERS = '([*_]{0,3})';

const PARTICIPANT_COUNTS: [RegExp, string][] = [
  [
    new RegExp(
      `${NOT_A_LIMIT}${COUNT_GUARD}(?<![*_])${MD_MARKERS}${COUNT_DIGITS}${MD_MARKERS}(?=\\s+${PARTICIPANT_NOUN}\\b)`,
      'gi',
    ),
    '$1{count}$2',
  ],
  [new RegExp(`\\b(${PARTICIPANT_NOUN})(\\s*[:=]\\s*)${COUNT_NUM}(?![\\w])`, 'gi'), '$1$2{count}'],
];

/** Mask how many people signed up ("1,204 participants"), not team-size rules. */
export function maskParticipantCounts(text: string): string {
  return PARTICIPANT_COUNTS.reduce((acc, [re, ph]) => acc.replace(re, ph), text);
}

/** "Showing 24 hackathons", "Showing 1-20 of 345 results". */
const LISTING_COUNT =
  /\b(showing|displaying)\s+(?:\d[\d,]*\s*(?:[-–]|to)\s*\d[\d,]*\s+of\s+)?\d[\d,]*(?=\s+[A-Za-z])/gi;

/** Mask the size of a listing: an added or removed item still shows as its own block. */
export function maskListingCounts(text: string): string {
  return text.replace(LISTING_COUNT, '$1 {count}');
}

/** The v3 per-block steps (after v2's). Code blocks are left as they are. */
export function applyV3Masks(block: Block, opts: NormalizeOptions = {}): Block {
  if (block.kind === 'code') return block;
  let text = maskListingCounts(maskParticipantCounts(block.text));
  if (opts.countdowns !== false) text = maskCountdowns(text);
  return text === block.text ? block : { ...block, text };
}

/**
 * Tokens whose change must always reach an alert, even in a block that churns:
 * dates and times left in normalized text (volatile ones are already masked),
 * plus countdowns when the watch keeps them. Churn suppression compares these.
 */
export function protectedTokens(text: string, opts: NormalizeOptions = {}): string[] {
  const found: { at: number; token: string }[] = [];
  const taken: [number, number][] = [];
  const res = DATES_AND_TIMES.map(([re]) => re);
  if (opts.countdowns === false) res.push(...COUNTDOWNS.map(([re]) => re));
  for (const re of res) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      const start = m.index;
      const end = start + m[0].length;
      // Longer forms run first; skip pieces of a date already found.
      if (taken.some(([s, e]) => start < e && end > s)) continue;
      taken.push([start, end]);
      found.push({ at: start, token: m[0] });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.token);
}

const THEMATIC_BREAK = /^(?:-{3,}|\*{3,}|_{3,})$/;
/** At most this many blocks after the last `---` count as a footer. */
const MAX_FOOTER_BLOCKS = 3;

/**
 * Index of the first footer block: the short tail after the page's last
 * thematic break (`---`), if no heading follows it. `blocks.length` if none.
 */
export function footerStart(blocks: Block[]): number {
  let lastBreak = -1;
  blocks.forEach((b, i) => {
    if (b.kind === 'paragraph' && THEMATIC_BREAK.test(b.text.replace(/\s+/g, ''))) lastBreak = i;
  });
  if (lastBreak === -1) return blocks.length;
  const tail = blocks.slice(lastBreak + 1);
  if (tail.length === 0 || tail.length > MAX_FOOTER_BLOCKS) return blocks.length;
  if (tail.some((b) => b.kind === 'heading')) return blocks.length;
  return lastBreak + 1;
}

// --- 5. blocks ---------------------------------------------------------------

export type Block = {
  kind: 'heading' | 'paragraph' | 'list-item' | 'table-row' | 'code';
  text: string;
  /** Text of the nearest heading above this block, if any. */
  section: string | null;
  /** Heading level (1-6) for headings. */
  level?: number;
};

const HEADING = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^\s*(?:-|\d+\.)\s+/;
const TABLE_ROW = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/**
 * Split normalized Markdown into blocks. Headings, list items and table rows
 * are each their own block, so adding one row or one bullet shows up as one
 * added block. Paragraph lines are joined with spaces, so re-wrapping text
 * doesn't count as a change.
 */
export function splitBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let section: string | null = null;
  let para: string[] = [];
  let code: string[] | null = null;

  const flush = () => {
    if (para.length) blocks.push({ kind: 'paragraph', text: para.join(' '), section });
    para = [];
  };

  for (const line of markdown.split('\n')) {
    if (code) {
      code.push(line);
      if (/^\s*(```|~~~)/.test(line)) {
        blocks.push({ kind: 'code', text: code.join('\n'), section });
        code = null;
      }
      continue;
    }
    if (/^\s*(```|~~~)/.test(line)) {
      flush();
      code = [line];
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      section = heading[2]!.replace(/#+\s*$/, '').trim();
      blocks.push({ kind: 'heading', text: line.trim(), section, level: heading[1]!.length });
      continue;
    }
    if (TABLE_ROW.test(line)) {
      flush();
      if (!TABLE_SEPARATOR.test(line)) {
        const text = line
          .trim()
          .replace(/\s*\|\s*/g, ' | ')
          .trim();
        blocks.push({ kind: 'table-row', text, section });
      }
      continue;
    }
    if (LIST_ITEM.test(line)) {
      flush();
      blocks.push({ kind: 'list-item', text: line.trim(), section });
      continue;
    }
    // An indented line right after a list item continues it.
    const last = blocks.at(-1);
    if (para.length === 0 && /^\s{2,}\S/.test(line) && last?.kind === 'list-item') {
      last.text += ` ${line.trim()}`;
      continue;
    }
    para.push(line.trim());
  }
  flush();
  if (code) blocks.push({ kind: 'code', text: code.join('\n'), section });
  return blocks;
}

// --- 6. boilerplate ----------------------------------------------------------

const BoilerplateSchema = z.object({
  blocks: z.array(z.string()),
  sections: z.array(z.string()),
});

export type BoilerplateRules = { blocks: RegExp[]; sections: RegExp[] };

export const BOILERPLATE_FILE = new URL('../../config/boilerplate.json', import.meta.url);

export function loadBoilerplate(file: URL | string = BOILERPLATE_FILE): BoilerplateRules {
  const raw = BoilerplateSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const compile = (list: string[]) =>
    list.map((src) => {
      try {
        return new RegExp(src, 'i');
      } catch (err) {
        throw new Error(`Bad regex in ${String(file)}: ${src} (${String(err)})`, { cause: err });
      }
    });
  return { blocks: compile(raw.blocks), sections: compile(raw.sections) };
}

/**
 * Block rules only apply to short blocks. A banner or a newsletter prompt is a
 * sentence or two; a long paragraph that mentions cookies is article content.
 */
export const MAX_BOILERPLATE_BLOCK_CHARS = 250;

/**
 * Drop short, standalone blocks matching a boilerplate pattern, and whole
 * sections whose heading matches.
 */
export function removeBoilerplate(blocks: Block[], rules: BoilerplateRules): Block[] {
  const kept: Block[] = [];
  let droppingLevel: number | null = null;
  for (const block of blocks) {
    if (block.kind === 'heading') {
      if (droppingLevel !== null && block.level! <= droppingLevel) droppingLevel = null;
      const title = block.text.replace(/^#+\s*/, '');
      if (droppingLevel === null && rules.sections.some((re) => re.test(title))) {
        droppingLevel = block.level!;
        continue;
      }
    }
    if (droppingLevel !== null) continue;
    if (block.kind !== 'heading' && block.kind !== 'code') {
      // Match on the visible text, without list/table syntax.
      const plain = block.text.replace(/^(?:-|\d+\.)\s+/, '').replace(/^\|\s*|\s*\|$/g, '');
      const short = plain.length <= MAX_BOILERPLATE_BLOCK_CHARS;
      if (short && rules.blocks.some((re) => re.test(plain))) continue;
    }
    kept.push(block);
  }
  return kept;
}

// --- the pipeline ------------------------------------------------------------

export type Normalized = { text: string; blocks: Block[] };

let defaultRules: BoilerplateRules | undefined;

/** Steps 1-2. Per-watch ignore patterns (step 3) run on this output. */
export function prepareText(markdown: string): string {
  return stripTrackingParams(normalizeWhitespace(markdown));
}

/** Steps 4-6, on text that has been through `prepareText` (and ignore patterns). */
export function finishNormalize(
  text: string,
  boilerplate?: BoilerplateRules,
  version: RulesVersion = CURRENT_RULES,
  opts: NormalizeOptions = {},
): Normalized {
  const rules = boilerplate ?? (defaultRules ??= loadBoilerplate());
  const raw = splitBlocks(text);
  const footer = footerStart(raw);
  let masked = raw.map((b, i) => ({ ...b, text: maskVolatile(b.text, { footer: i >= footer }) }));
  if (version !== 'v1') masked = masked.map(applyV2Masks);
  if (version === 'v3') masked = masked.map((b) => applyV3Masks(b, opts));
  let blocks = removeBoilerplate(masked, rules);
  if (version !== 'v1') blocks = sortListRuns(blocks);
  return { text: blocks.map((b) => b.text).join('\n\n'), blocks };
}

/** The whole pipeline, without per-watch ignore patterns. */
export function normalize(
  markdown: string,
  boilerplate?: BoilerplateRules,
  version: RulesVersion = CURRENT_RULES,
  opts: NormalizeOptions = {},
): Normalized {
  return finishNormalize(prepareText(markdown), boilerplate, version, opts);
}
