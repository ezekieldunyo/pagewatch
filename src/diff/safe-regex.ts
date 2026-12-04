/**
 * Running user-supplied regexes safely.
 *
 * JavaScript regexes backtrack, so a pattern like `(a+)+$` can take
 * exponential time on the right input (ReDoS). A regex runs synchronously, so
 * a bad one would freeze the whole worker process: every other watch included.
 *
 * Defences:
 * 1. `validatePattern`: max 200 characters, must compile, at most 20 per watch.
 * 2. `RegexRunner`: patterns run in a separate worker thread. If it doesn't
 *    answer within the time limit, the thread is terminated (which stops even
 *    a regex stuck in a loop) and a fresh one is started for the next call.
 */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

export const MAX_PATTERN_LENGTH = 200;
export const MAX_PATTERNS = 20;
/** Flags every ignore pattern runs with: global, case-insensitive, multiline. */
export const IGNORE_FLAGS = 'gim';
export const DEFAULT_REGEX_TIMEOUT_MS = 100;

/** Returns a problem description, or null if the pattern is acceptable. */
export function validatePattern(pattern: string): string | null {
  if (pattern.length === 0) return 'pattern is empty';
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `pattern is longer than ${MAX_PATTERN_LENGTH} characters`;
  }
  try {
    new RegExp(pattern, IGNORE_FLAGS);
  } catch (err) {
    return `invalid regex: ${err instanceof Error ? err.message : String(err)}`;
  }
  // Matching the empty string would make "remove matches" a no-op at best.
  if (new RegExp(`^(?:${pattern})$`, 'i').test('')) return 'pattern matches empty text';
  return null;
}

export class RegexTimeout extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Ignore patterns took longer than ${timeoutMs} ms and were stopped`);
    this.name = 'RegexTimeout';
  }
}

// Runs in the worker thread. Plain JS so it works the same under tsx and node.
const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ id, text, patterns, flags }) => {
  try {
    let out = text;
    for (const p of patterns) out = out.replace(new RegExp(p, flags), '');
    parentPort.postMessage({ id, text: out });
  } catch (err) {
    parentPort.postMessage({ id, error: String(err) });
  }
});
`;

type Reply = { id: number; text?: string; error?: string };

/** Applies ignore patterns in a worker thread with a time limit. */
export class RegexRunner {
  private worker: Worker | null = null;
  /** Resolves when the current worker thread has started. */
  private online: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  /** One request at a time: a timeout kills the thread, so requests mustn't share it. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly timeoutMs = DEFAULT_REGEX_TIMEOUT_MS) {}

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(WORKER_SOURCE, { eval: true });
      this.online = once(this.worker, 'online');
      // Idle threads don't keep the process alive; run() refs it while busy.
      this.worker.unref();
    }
    return this.worker;
  }

  /** Remove every match of every pattern from `text`. Throws RegexTimeout if too slow. */
  apply(text: string, patterns: string[]): Promise<string> {
    if (patterns.length === 0) return Promise.resolve(text);
    const run = this.queue.then(() => this.run(text, patterns));
    this.queue = run.catch(() => {});
    return run;
  }

  private async run(text: string, patterns: string[]): Promise<string> {
    const worker = this.ensureWorker();
    // Keep the process alive while we wait on the thread (a script that is
    // only waiting for this answer would otherwise exit).
    worker.ref();
    try {
      // Thread start-up time doesn't count against the regex time limit.
      await this.online;
      return await this.request(worker, text, patterns);
    } finally {
      worker.unref();
    }
  }

  private request(worker: Worker, text: string, patterns: string[]): Promise<string> {
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        // terminate() stops the thread even mid-regex; start fresh next time.
        void worker.terminate();
        this.worker = null;
        reject(new RegexTimeout(this.timeoutMs));
      }, this.timeoutMs);
      const onMessage = (msg: Reply) => {
        if (msg.id !== id) return;
        cleanup();
        if (msg.error !== undefined) reject(new Error(msg.error));
        else resolve(msg.text!);
      };
      const onError = (err: Error) => {
        cleanup();
        this.worker = null;
        reject(err);
      };
      const cleanup = () => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.postMessage({ id, text, patterns, flags: IGNORE_FLAGS });
    });
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}

let shared: RegexRunner | undefined;

/** The process-wide runner used by the crawl pipeline. */
export function sharedRegexRunner(): RegexRunner {
  return (shared ??= new RegexRunner());
}
