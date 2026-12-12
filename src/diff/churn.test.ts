import { describe, expect, it } from 'vitest';
import { splitSuppressed } from './churn.js';
import type { BlockChange } from './detect.js';

const modified = (key: string, before: string, after: string): BlockChange => ({
  kind: 'modified',
  section: key.split('|')[0]!,
  key,
  before,
  after,
  words: [],
});
const added = (key: string, text: string): BlockChange => ({
  kind: 'added',
  section: key.split('|')[0]!,
  key,
  text,
});
const removed = (key: string, text: string): BlockChange => ({
  kind: 'removed',
  section: key.split('|')[0]!,
  key,
  text,
});

const DEAL = "Today's deal|paragraph|0";
const ITEM = 'Open|list-item|0';

describe('splitSuppressed (guarded)', () => {
  const guard = { countdownsMasked: true };

  it('suppresses a noisy block whose text rotates', () => {
    const c = modified(DEAL, 'Free socks today.', 'Free hats today.');
    expect(splitSuppressed([c], new Set([DEAL]), guard)).toEqual({
      meaningful: [],
      suppressed: [c],
    });
  });

  it('suppresses a noisy paragraph replaced in place (removed + added at one position)', () => {
    const r = removed(DEAL, 'Two months free when you pay yearly.');
    const a = added(DEAL, 'Refer a friend, get a month free.');
    expect(splitSuppressed([r, a], new Set([DEAL]), guard).suppressed).toEqual([r, a]);
  });

  it('never suppresses a changed date, even in a noisy block', () => {
    const c = modified(DEAL, 'Sale ends Dec 12, 2026.', 'Sale ends Dec 19, 2026.');
    expect(splitSuppressed([c], new Set([DEAL]), guard).meaningful).toEqual([c]);
  });

  it('never suppresses an added or removed list item', () => {
    const a = added(ITEM, '- New Jam · Jan 5 - Jan 9, 2027');
    const r = removed('Open|list-item|3', '- Old Jam · Oct 1 - Oct 9, 2026');
    const noisy = new Set([ITEM, 'Open|list-item|3']);
    expect(splitSuppressed([a, r], noisy, guard).meaningful).toEqual([a, r]);
  });

  it('never suppresses an item replaced by a different item at the same position', () => {
    const r = removed(ITEM, '- Old Jam');
    const a = added(ITEM, '- New Jam');
    expect(splitSuppressed([r, a], new Set([ITEM]), guard).meaningful).toEqual([r, a]);
  });

  it('never suppresses a pure addition at a noisy position', () => {
    const a = added(DEAL, 'A brand-new paragraph.');
    expect(splitSuppressed([a], new Set([DEAL]), guard).meaningful).toEqual([a]);
  });

  it('keeps countdown ticks when countdown masking is off', () => {
    const c = modified(ITEM, '- Jam · 12 days left', '- Jam · 11 days left');
    expect(splitSuppressed([c], new Set([ITEM]), { countdownsMasked: false }).meaningful).toEqual([
      c,
    ]);
  });

  it('does not touch blocks that are not noisy', () => {
    const c = modified(DEAL, 'a', 'b');
    expect(splitSuppressed([c], new Set(), guard).meaningful).toEqual([c]);
  });
});

describe('splitSuppressed: lines that have come and gone before', () => {
  const PLAY = 'Friday|paragraph|6';
  const line = 'Play: Datasette Charts';
  const flapped = new Set([line]);
  const guard = { countdownsMasked: true, flapped };

  it('hides a removal at a noisy position when the same line was added and removed before', () => {
    const r = removed(PLAY, line);
    expect(splitSuppressed([r], new Set([PLAY]), guard).suppressed).toEqual([r]);
  });

  it('hides a re-addition of such a line, list items included', () => {
    const a = added(ITEM, line);
    expect(splitSuppressed([a], new Set([ITEM]), guard).suppressed).toEqual([a]);
  });

  it('still alerts on a line without that history', () => {
    const r = removed(PLAY, 'Play: a video seen for the first time');
    expect(splitSuppressed([r], new Set([PLAY]), guard).meaningful).toEqual([r]);
  });

  it('still alerts when the position is not noisy', () => {
    const r = removed(PLAY, line);
    expect(splitSuppressed([r], new Set(), guard).meaningful).toEqual([r]);
  });
});

describe('splitSuppressed (unguarded, rules v1/v2)', () => {
  it('suppresses everything at a noisy position, as before', () => {
    const c = modified(DEAL, 'Sale ends Dec 12, 2026.', 'Sale ends Dec 19, 2026.');
    const a = added(ITEM, '- New Jam');
    expect(splitSuppressed([c, a], new Set([DEAL, ITEM]), null).suppressed).toEqual([c, a]);
  });
});
