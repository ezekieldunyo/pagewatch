import { describe, expect, it, vi } from 'vitest';
import { ContextDevFetcher } from './client.js';
import { AuthError, FetchFailed, RateLimited, Timeout } from './errors.js';
import { FakeFetcher } from './fake.js';
import { loadFixtures } from './fixtures.js';

const docsExample = loadFixtures().find((f) => f.source === 'docs-example');
if (!docsExample) throw new Error('docs-example fixture missing');
const okBody = docsExample.response;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeClient(fetchMock: typeof fetch, timeoutMs = 30_000) {
  const sleep = vi.fn(async (_ms: number) => {});
  const client = new ContextDevFetcher({
    apiKey: 'ctxt_secret_test',
    fetch: fetchMock,
    sleep,
    random: () => 0.5,
    timeoutMs,
  });
  return { client, sleep };
}

describe('ContextDevFetcher', () => {
  it('returns markdown, raw response and credits on success', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, okBody));
    const { client } = makeClient(fetchMock);

    const result = await client.fetchPage('https://example.com/');

    expect(result.markdown).toMatch(/^# Example Domain/);
    expect(result.raw).toEqual(okBody);
    expect(result.creditsUsed).toBe(1);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.context.dev/v1/web/scrape');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer ctxt_secret_test');
    expect(JSON.parse(init?.body as string)).toMatchObject({
      url: 'https://example.com/',
      formats: { markdown: true },
      maxAgeMs: 0,
    });
  });

  it('maps 401 to AuthError without retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(401, { error_code: 'UNAUTHORIZED', message: 'Invalid API key', request_id: 'r1' }),
    );
    const { client } = makeClient(fetchMock);

    const err = await client.fetchPage('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err).toMatchObject({ status: 401, requestId: 'r1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps 429 to RateLimited with Retry-After, without retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(
        429,
        { error_code: 'RATE_LIMITED', message: 'Slow down', request_id: 'r2' },
        { 'retry-after': '7' },
      ),
    );
    const { client } = makeClient(fetchMock);

    const err = await client.fetchPage('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimited);
    expect(err).toMatchObject({ retryAfterSeconds: 7, errorCode: 'RATE_LIMITED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries once on 500 with jittered backoff, then succeeds', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(500, { message: 'oops', request_id: 'r3' }))
      .mockResolvedValueOnce(json(200, okBody));
    const { client, sleep } = makeClient(fetchMock);

    const result = await client.fetchPage('https://example.com/');
    expect(result.markdown).toMatch(/Example Domain/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0]![0]).toBe(500); // base 500ms * (0.5 + 0.5)
  });

  it('gives up after one retry on repeated 5xx', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => json(502, { message: 'bad gateway' }));
    const { client } = makeClient(fetchMock);

    const err = await client.fetchPage('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchFailed);
    expect(err).toMatchObject({ status: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries once on a network error', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json(200, okBody));
    const { client } = makeClient(fetchMock);

    await expect(client.fetchPage('https://example.com/')).resolves.toMatchObject({
      creditsUsed: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('throws Timeout when the request exceeds the client timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const { client } = makeClient(fetchMock, 20);

    await expect(client.fetchPage('https://example.com/')).rejects.toBeInstanceOf(Timeout);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps a 408 from Context.dev to Timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(408, { error_code: 'REQUEST_TIMEOUT', message: 'too slow', request_id: 'r4' }),
    );
    const { client } = makeClient(fetchMock);
    await expect(client.fetchPage('https://example.com/')).rejects.toBeInstanceOf(Timeout);
  });

  it('throws FetchFailed when the markdown output failed inside a 200', async () => {
    const body = {
      url: 'https://example.com/',
      markdown: {
        requested: true,
        success: false,
        data: null,
        error_code: 'WEBSITE_BLOCKED',
        message: 'blocked',
      },
      request_id: 'r5',
    };
    const fetchMock = vi.fn<typeof fetch>(async () => json(200, body));
    const { client } = makeClient(fetchMock);

    const err = await client.fetchPage('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchFailed);
    expect(err).toMatchObject({ errorCode: 'WEBSITE_BLOCKED', requestId: 'r5' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps 402 (out of credits) to FetchFailed without retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json(402, {
        error_code: 'USAGE_EXCEEDED',
        message: 'Insufficient credits',
        request_id: 'r6',
      }),
    );
    const { client } = makeClient(fetchMock);
    const err = await client.fetchPage('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchFailed);
    expect(err).toMatchObject({ status: 402, errorCode: 'USAGE_EXCEEDED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('FakeFetcher', () => {
  it('serves fixtures by URL and records calls', async () => {
    const fake = new FakeFetcher();
    const result = await fake.fetchPage('https://example.com');
    expect(result.markdown).toMatch(/Example Domain/);
    expect(fake.calls).toEqual(['https://example.com']);
  });

  it('throws FetchFailed for unknown URLs', async () => {
    const fake = new FakeFetcher();
    await expect(fake.fetchPage('https://unknown.test/')).rejects.toBeInstanceOf(FetchFailed);
  });
});
