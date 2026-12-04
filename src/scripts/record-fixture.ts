import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.js';
import { ContextDevFetcher } from '../contextdev/client.js';
import { FIXTURES_DIR, fixtureFileName, type Fixture } from '../contextdev/fixtures.js';

const url = process.argv[2];
if (!url || !/^https?:\/\//i.test(url)) {
  console.error('Usage: pnpm record-fixture <http(s) url>');
  process.exit(1);
}

console.warn(
  '\n⚠  This makes a REAL Context.dev API call and uses credits (about 1 per scrape).\n',
);

const config = loadConfig();
const fetcher = new ContextDevFetcher({ apiKey: config.CONTEXTDEV_API_KEY });
const result = await fetcher.fetchPage(url);

const fixture: Fixture = {
  url,
  recordedAt: new Date().toISOString(),
  source: 'recorded',
  latencyMs: result.latencyMs,
  response: result.raw,
};
mkdirSync(FIXTURES_DIR, { recursive: true });
const path = join(FIXTURES_DIR, fixtureFileName(url));
writeFileSync(path, JSON.stringify(fixture, null, 2) + '\n');

console.log(`Saved ${path}`);
console.log(`  markdown: ${result.markdown.length} chars, latency: ${result.latencyMs} ms`);
console.log(`  credits used: ${result.creditsUsed ?? 'not reported'}`);
