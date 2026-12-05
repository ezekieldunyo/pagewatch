import { FetchFailed } from './errors.js';
import { loadFixtures, type Fixture } from './fixtures.js';
import { parseScrapeResponse } from './parse.js';
import type { FetchResult, PageFetcher } from './types.js';

/**
 * Fixture-backed fetcher for tests and offline development. Never touches the network.
 * Responses go through the same parser as the real client.
 */
export class FakeFetcher implements PageFetcher {
  private readonly byUrl = new Map<string, Fixture>();
  readonly calls: string[] = [];

  constructor(fixtures: Fixture[] = loadFixtures()) {
    for (const f of fixtures) this.byUrl.set(normalize(f.url), f);
  }

  async fetchPage(url: string): Promise<FetchResult> {
    this.calls.push(url);
    const fixture = this.byUrl.get(normalize(url));
    if (!fixture) {
      throw new FetchFailed(`FakeFetcher: no fixture for ${url}`, 404, 'NO_FIXTURE');
    }
    const parsed = parseScrapeResponse(fixture.response);
    return {
      markdown: parsed.markdown,
      raw: fixture.response,
      latencyMs: fixture.latencyMs,
      creditsUsed: parsed.creditsConsumed,
      creditsRemaining: parsed.creditsRemaining,
    };
  }
}

function normalize(url: string): string {
  return new URL(url).href;
}
