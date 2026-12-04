/**
 * Markdown normalization: turn a snapshot into the text we compare, so noise
 * (formatting, tracking params, timestamps, cookie banners, rotating blocks)
 * doesn't count as a change.
 *
 * Pipeline, each step exported and tested on its own:
 *   1. normalizeWhitespace   line endings, spaces, list markers, emphasis
 *   2. stripTrackingParams   utm_*, fbclid, gclid, ref, session IDs, ...
 *   3. (ignore patterns)     per-watch regexes, applied by the caller
 *   4. maskVolatile          dates, times, "3 hours ago", years, IDs, tokens
 *   5. splitBlocks           headings, paragraphs, list items, table rows
 *   6. removeBoilerplate     drop matching blocks and whole sections
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';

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

/** Order matters: longer, more specific forms first. */
const VOLATILE: [RegExp, string][] = [
  // 2026-03-03T12:00:00Z, 2026-03-03 12:00
  [
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
    '{datetime}',
  ],
  [/\b\d{4}-\d{2}-\d{2}\b/g, '{date}'],
  // March 3, 2026 / Mar 3rd 2026 / 3 March 2026
  [new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, 'gi'), '{date}'],
  [new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH},?\\s+\\d{4}\\b`, 'gi'), '{date}'],
  // 03/03/2026, 3/3/26 (slashes only: dotted forms look like version numbers)
  [/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '{date}'],
  // 12:04, 12:04:33, 12:04 PM UTC
  [/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?(?:\s*(?:UTC|GMT|[A-Z]{2,4}T)\b)?/gi, '{time}'],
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

/** Replace dates, times, relative times, years and random IDs with placeholders. */
export function maskVolatile(text: string): string {
  return VOLATILE.reduce((acc, [re, placeholder]) => acc.replace(re, placeholder), text);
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

/** Drop blocks matching a boilerplate pattern, and whole sections whose heading matches. */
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
      if (rules.blocks.some((re) => re.test(plain))) continue;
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
export function finishNormalize(text: string, boilerplate?: BoilerplateRules): Normalized {
  const rules = boilerplate ?? (defaultRules ??= loadBoilerplate());
  const blocks = removeBoilerplate(splitBlocks(maskVolatile(text)), rules);
  return { text: blocks.map((b) => b.text).join('\n\n'), blocks };
}

/** The whole pipeline, without per-watch ignore patterns. */
export function normalize(markdown: string, boilerplate?: BoilerplateRules): Normalized {
  return finishNormalize(prepareText(markdown), boilerplate);
}
