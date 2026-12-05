/**
 * Side-by-side diff of one change: removed blocks on the left (red), added on
 * the right (green), modified blocks on both sides with word-level highlights.
 *
 * SECURITY: everything here is text from crawled pages, which is untrusted
 * input. It is only ever rendered as React text children, never as HTML, so a
 * page containing `<script>` or `<img onerror>` shows those characters
 * literally (see DiffView.test.tsx). Don't add dangerouslySetInnerHTML or a
 * Markdown-to-HTML renderer here; ESLint bans the former.
 */
import type { BlockChangeDto } from '../../../src/shared/api';
import { cx } from './ui';

type Side = 'before' | 'after';

function Words({
  block,
  side,
}: {
  block: Extract<BlockChangeDto, { kind: 'modified' }>;
  side: Side;
}) {
  return (
    <>
      {block.words.map((part, i) => {
        // The left side shows removed words, the right side added ones; both show unchanged.
        if (side === 'before' && part.added) return null;
        if (side === 'after' && part.removed) return null;
        const changed = part.added || part.removed;
        return (
          <span
            key={i}
            className={cx(
              changed &&
                side === 'before' &&
                'rounded-sm bg-red-200/80 text-red-950 line-through decoration-red-400/60',
              changed && side === 'after' && 'rounded-sm bg-emerald-200/80 text-emerald-950',
            )}
          >
            {part.value}
          </span>
        );
      })}
    </>
  );
}

function Cell({ block, side, noise }: { block: BlockChangeDto; side: Side; noise: boolean }) {
  const base =
    'min-h-10 whitespace-pre-wrap break-words px-3 py-2 font-mono text-[13px] leading-relaxed';
  const empty = (
    <div
      className={cx(
        base,
        'bg-[repeating-linear-gradient(135deg,transparent,transparent_6px,rgb(241_245_249)_6px,rgb(241_245_249)_12px)]',
      )}
    />
  );

  if (noise) {
    const text =
      block.kind === 'modified' ? (side === 'before' ? block.before : block.after) : block.text;
    const present = block.kind === 'modified' || (block.kind === 'added') === (side === 'after');
    return present ? <div className={cx(base, 'text-slate-400')}>{text}</div> : empty;
  }

  switch (block.kind) {
    case 'added':
      return side === 'after' ? (
        <div className={cx(base, 'border-l-2 border-emerald-500 bg-emerald-50 text-emerald-950')}>
          {block.text}
        </div>
      ) : (
        empty
      );
    case 'removed':
      return side === 'before' ? (
        <div className={cx(base, 'border-l-2 border-red-500 bg-red-50 text-red-950')}>
          {block.text}
        </div>
      ) : (
        empty
      );
    case 'modified':
      return (
        <div
          className={cx(
            base,
            'border-l-2 border-amber-400',
            side === 'before' ? 'bg-red-50/40' : 'bg-emerald-50/40',
          )}
        >
          <Words block={block} side={side} />
        </div>
      );
  }
}

const KIND_LABEL = { added: 'Added', removed: 'Removed', modified: 'Modified' } as const;

function Row({ block, noise }: { block: BlockChangeDto; noise: boolean }) {
  return (
    <li className={cx('border-t border-slate-100 first:border-t-0', noise && 'opacity-80')}>
      <div className="flex items-center gap-2 px-3 pt-2 text-[11px] font-medium uppercase tracking-wide text-slate-400">
        <span>{noise ? 'Noise (suppressed)' : KIND_LABEL[block.kind]}</span>
        {block.section && (
          <>
            <span aria-hidden>·</span>
            <span className="normal-case tracking-normal">{block.section}</span>
          </>
        )}
      </div>
      <div className="grid grid-cols-1 gap-px md:grid-cols-2">
        <div>
          <span className="sr-only">Before: </span>
          <Cell block={block} side="before" noise={noise} />
        </div>
        <div>
          <span className="sr-only">After: </span>
          <Cell block={block} side="after" noise={noise} />
        </div>
      </div>
    </li>
  );
}

export function DiffView({
  blocks,
  suppressed,
  showNoise,
}: {
  blocks: BlockChangeDto[];
  suppressed: BlockChangeDto[];
  showNoise: boolean;
}) {
  const rows = [
    ...blocks.map((block) => ({ block, noise: false })),
    ...(showNoise ? suppressed.map((block) => ({ block, noise: true })) : []),
  ];
  return (
    <div data-testid="diff">
      <div className="hidden grid-cols-2 border-b border-slate-200 text-xs font-semibold text-slate-500 md:grid">
        <div className="px-3 py-2">Before</div>
        <div className="border-l border-slate-200 px-3 py-2">After</div>
      </div>
      <ul>
        {rows.map(({ block, noise }, i) => (
          <Row key={i} block={block} noise={noise} />
        ))}
      </ul>
    </div>
  );
}
