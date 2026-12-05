import type { ContextDevError } from './errors.js';
import { AuthError, FetchFailed, RateLimited, Timeout } from './errors.js';
import { parseScrapeResponse } from './parse.js';
import { ErrorResponseSchema, type FetchResult, type PageFetcher } from './types.js';

export type { FetchResult, PageFetcher } from './types.js';
export { FakeFetcher } from './fake.js';

export const CONTEXTDEV_BASE_URL = 'https://api.context.dev/v1';

export type ContextDevFetcherOptions = {
  apiKey: string;
  baseUrl?: string;
  /** Client-side timeout per attempt. Default 30s. */
  timeoutMs?: number;
  /** Injected for tests. */
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

const RETRY_BASE_DELAY_MS = 500;

/** Real Context.dev client. One request per call, plus one retry on 5xx or network errors. */
export class ContextDevFetcher implements PageFetcher {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(opts: ContextDevFetcherOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? CONTEXTDEV_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
  }

  async fetchPage(url: string): Promise<FetchResult> {
    try {
      return await this.attempt(url);
    } catch (err) {
      if (!isRetryable(err)) throw err;
      // Full jitter between 0.5x and 1.5x of the base delay.
      await this.sleep(RETRY_BASE_DELAY_MS * (0.5 + this.random()));
      return await this.attempt(url);
    }
  }

  private async attempt(url: string): Promise<FetchResult> {
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res: Response;
    let body: unknown;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/web/scrape`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(this.requestBody(url)),
        signal: controller.signal,
      });
      body = await res.json().catch(() => null);
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Timeout(`Context.dev request timed out after ${this.timeoutMs}ms`);
      }
      throw new FetchFailed(
        `Network error calling Context.dev: ${describeNetworkError(err)}`,
        null,
        undefined,
        undefined,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }
    const latencyMs = Math.round(performance.now() - started);

    if (!res.ok) throw toError(res, body);

    const parsed = parseScrapeResponse(body);
    return {
      markdown: parsed.markdown,
      raw: body,
      latencyMs,
      creditsUsed: parsed.creditsConsumed ?? headerInt(res, 'x-credits-used'),
      creditsRemaining: parsed.creditsRemaining,
    };
  }

  private requestBody(url: string) {
    // Server-side deadline a bit under ours, so Context.dev answers with a 408
    // (which we can classify) instead of us aborting blind.
    const serverTimeoutMs = Math.max(1_000, Math.min(this.timeoutMs - 5_000, 300_000));
    return {
      url,
      formats: { markdown: true },
      // Drop nav/header/footer/sidebars: less noise for change detection.
      sharedParams: { mainContentOnly: true },
      // A monitor needs the live page, not Context.dev's (default 3-day) cache.
      maxAgeMs: 0,
      timeoutOpts: { milliseconds: serverTimeoutMs },
    };
  }
}

/** undici's "fetch failed" hides the real reason (ECONNRESET, ENOTFOUND, ...) in `cause`. */
function describeNetworkError(err: unknown): string {
  const base = String(err);
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause;
  if (!cause) return base;
  return `${base} (${[cause.code, cause.message].filter(Boolean).join(': ')})`;
}

function isRetryable(err: unknown): boolean {
  return err instanceof FetchFailed && (err.status === null || err.status >= 500);
}

function headerInt(res: Response, name: string): number | null {
  const value = res.headers.get(name);
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toError(res: Response, body: unknown): ContextDevError {
  const parsed = ErrorResponseSchema.safeParse(body);
  const info = parsed.success ? parsed.data : {};
  const code = info.error_code;
  const requestId = info.request_id ?? res.headers.get('x-request-id') ?? undefined;
  const detail = typeof info.message === 'string' ? info.message : res.statusText;
  const message = `Context.dev ${res.status}${code ? ` ${code}` : ''}: ${detail}`;

  switch (res.status) {
    case 401:
    case 403:
      return new AuthError(message, res.status, code, requestId);
    case 408:
      return new Timeout(message, code, requestId);
    case 429:
      return new RateLimited(message, headerInt(res, 'retry-after'), code, requestId);
    default:
      return new FetchFailed(message, res.status, code, requestId);
  }
}
