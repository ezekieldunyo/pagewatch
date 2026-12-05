// @vitest-environment jsdom
/**
 * Stored-XSS check: a change whose page text contains <script>, <img onerror>,
 * <svg onload>, <iframe> and javascript: links must render as inert text.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChangeDetailSchema } from '../../../src/shared/api';
import { DiffView } from './DiffView';
import fixture from './fixtures/xss-change.json';

const change = ChangeDetailSchema.parse(fixture);
declare global {
  interface Window {
    __xss?: string;
  }
}

afterEach(cleanup);

describe('DiffView with hostile page content', () => {
  it('renders <script>, <img onerror> and friends as text, creating no elements', () => {
    const { container } = render(
      <DiffView blocks={change.diff.blocks} suppressed={change.diff.suppressed} showNoise />,
    );

    // No element from the page text made it into the DOM...
    for (const tag of ['script', 'img', 'svg', 'iframe', 'a']) {
      expect(container.querySelectorAll(tag), tag).toHaveLength(0);
    }
    expect(container.querySelectorAll('[onerror], [onload], [src], [href]')).toHaveLength(0);
    // ...and none of the payloads ran.
    expect(window.__xss).toBeUndefined();

    // The text is all there, literally, so the user can see what the page says.
    const text = container.textContent ?? '';
    expect(text).toContain("Nice post! <script>window.__xss = 'script'</script>");
    expect(text).toContain(`<img src=x onerror="window.__xss='img'"> $35`);
    expect(text).toContain(`<a href="javascript:window.__xss='link'">click</a>`);
    expect(text).toContain('<img src=x onerror=alert(1)>'); // section names too
    expect(text).toContain(`<svg onload="window.__xss='svg'"></svg>`); // suppressed noise too
  });

  it('shows word-level highlights inside modified blocks', () => {
    const { container } = render(
      <DiffView blocks={change.diff.blocks} suppressed={[]} showNoise={false} />,
    );
    const removed = [...container.querySelectorAll('.line-through')].map((e) => e.textContent);
    expect(removed).toEqual(['$29']);
    const added = [...container.querySelectorAll('.bg-emerald-200\\/80')].map((e) => e.textContent);
    expect(added).toEqual([`<img src=x onerror="window.__xss='img'"> $35`]);
  });

  it('hides suppressed noise unless asked', () => {
    const hidden = render(
      <DiffView
        blocks={change.diff.blocks}
        suppressed={change.diff.suppressed}
        showNoise={false}
      />,
    );
    expect(hidden.container.textContent).not.toContain('Deal:');
    expect(hidden.container.querySelectorAll('li')).toHaveLength(3);
  });
});
