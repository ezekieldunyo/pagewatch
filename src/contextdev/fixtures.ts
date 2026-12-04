import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** On-disk fixture format written by `pnpm record-fixture`. */
export const FixtureSchema = z.object({
  url: z.string(),
  recordedAt: z.string(),
  /** Where the response came from: a real API call, or copied from the docs. */
  source: z.enum(['recorded', 'docs-example']),
  latencyMs: z.number(),
  response: z.unknown(),
});
export type Fixture = z.infer<typeof FixtureSchema>;

/** File name for a URL's fixture: host + path, lowercased, non-alphanumerics collapsed to '-'. */
export function fixtureFileName(url: string): string {
  const u = new URL(url);
  const slug = `${u.hostname}${u.pathname}${u.search}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${slug}.json`;
}

export function loadFixtures(dir = FIXTURES_DIR): Fixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => FixtureSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
}
