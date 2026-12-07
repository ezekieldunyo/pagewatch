import { createInterface } from 'node:readline/promises';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ask, isInterrupt } from './prompt.js';

describe('ask', () => {
  it('returns the answer', async () => {
    expect(await ask({ question: async () => 'n' }, '> ')).toBe('n');
  });

  it('returns null when readline is interrupted with Ctrl+C', async () => {
    const input = new PassThrough();
    const rl = createInterface({ input, output: new PassThrough(), terminal: true });
    const answer = ask(rl, '> ');
    input.write('\x03'); // Ctrl+C in a terminal
    expect(await answer).toBeNull();
    rl.close();
  });

  it('returns null when input is closed (Ctrl+D)', async () => {
    const input = new PassThrough();
    const rl = createInterface({ input, output: new PassThrough() });
    const answer = ask(rl, '> ');
    rl.close();
    expect(await answer).toBeNull();
  });

  it('rethrows other errors', async () => {
    const boom = new Error('disk full');
    await expect(
      ask(
        {
          question: async () => {
            throw boom;
          },
        },
        '> ',
      ),
    ).rejects.toBe(boom);
  });
});

describe('isInterrupt', () => {
  it('recognizes AbortError and use-after-close, nothing else', () => {
    const abort = Object.assign(new Error('Aborted with Ctrl+C'), { name: 'AbortError' });
    const closed = Object.assign(new Error('readline was closed'), {
      code: 'ERR_USE_AFTER_CLOSE',
    });
    expect(isInterrupt(abort)).toBe(true);
    expect(isInterrupt(closed)).toBe(true);
    expect(isInterrupt(new Error('other'))).toBe(false);
    expect(isInterrupt('AbortError')).toBe(false);
  });
});
