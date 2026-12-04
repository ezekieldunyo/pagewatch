import { describe, expect, it } from 'vitest';
import { isNoisy, nextHistory, popcount } from './churn.js';
import { diffBlocks, diffSnapshots, similarity, summarize } from './detect.js';
import { splitBlocks } from './normalize.js';

const blocks = (md: string) => splitBlocks(md);

describe('diffBlocks', () => {
  it('reports an added block with its section', () => {
    const changes = diffBlocks(blocks('## A\n\none'), blocks('## A\n\none\n\ntwo'));
    expect(changes).toEqual([{ kind: 'added', section: 'A', key: 'A|paragraph|1', text: 'two' }]);
  });

  it('reports a removed block', () => {
    const changes = diffBlocks(blocks('- x\n- y'), blocks('- x'));
    expect(changes).toMatchObject([{ kind: 'removed', text: '- y' }]);
  });

  it('pairs a similar replacement as modified, with a word diff', () => {
    const changes = diffBlocks(
      blocks('Starter costs $29/month, billed monthly.'),
      blocks('Starter costs $35/month, billed monthly.'),
    );
    expect(changes).toHaveLength(1);
    const c = changes[0]!;
    expect(c.kind).toBe('modified');
    if (c.kind !== 'modified') return;
    expect(c.words.filter((w) => w.removed).map((w) => w.value.trim())).toContain('29');
    expect(c.words.filter((w) => w.added).map((w) => w.value.trim())).toContain('35');
  });

  it('treats an unrelated replacement as removed + added', () => {
    const changes = diffBlocks(blocks('Totally old text here.'), blocks('Brand new words now.'));
    expect(changes.map((c) => c.kind)).toEqual(['removed', 'added']);
  });

  it('gives a rotating block the same key each time', () => {
    const a = diffBlocks(blocks('# H\n\nDeal: socks'), blocks('# H\n\nDeal: hats'));
    const b = diffBlocks(blocks('# H\n\nDeal: hats'), blocks('# H\n\nDeal: mugs'));
    expect(a[0]!.key).toBe(b[0]!.key);
  });
});

describe('similarity', () => {
  it('is 1 for identical text and 0 for disjoint text', () => {
    expect(similarity('a b c', 'a b c')).toBe(1);
    expect(similarity('a b', 'c d')).toBe(0);
  });
});

describe('summarize', () => {
  it('names the sections that changed', () => {
    const changes = diffBlocks(
      blocks('## Pricing\n\n$29\n\n## Changelog\n\n- v1'),
      blocks('## Pricing\n\n$35\n\n## Changelog\n\n- v1\n- v2'),
    );
    expect(summarize(changes)).toBe('2 sections changed: Pricing, Changelog');
  });

  it('caps the list at three names', () => {
    const before = '# A\n\n1\n\n# B\n\n1\n\n# C\n\n1\n\n# D\n\n1';
    const after = '# A\n\n2\n\n# B\n\n2\n\n# C\n\n2\n\n# D\n\n2';
    expect(summarize(diffBlocks(blocks(before), blocks(after)))).toBe(
      '4 sections changed: A, B, C and 1 more',
    );
  });

  it('uses "Top of page" for content above the first heading', () => {
    expect(summarize(diffBlocks(blocks('x'), blocks('y')))).toBe('1 section changed: Top of page');
  });
});

describe('diffSnapshots', () => {
  it('takes the fast path when only noise differs', () => {
    expect(diffSnapshots('Updated 2 hours ago\n\nBody', 'Updated 5 hours ago\n\nBody')).toEqual({
      changed: false,
      blocks: [],
      summary: 'No change',
    });
  });
});

describe('churn history', () => {
  it('counts changes in the last 5 comparisons', () => {
    expect(popcount(0b10111)).toBe(4);
    let h = 0;
    for (const changed of [true, true, false, true]) h = nextHistory(h, changed);
    expect(h).toBe(0b1101);
    expect(isNoisy(h)).toBe(false);
    h = nextHistory(h, true);
    expect(isNoisy(h)).toBe(true);
  });

  it('forgets results older than the window', () => {
    let h = 0b11111;
    for (let i = 0; i < 5; i++) h = nextHistory(h, false);
    expect(h).toBe(0);
  });
});
