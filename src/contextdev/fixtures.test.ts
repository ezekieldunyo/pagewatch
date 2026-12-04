import { describe, expect, it } from 'vitest';
import { FakeFetcher } from './fake.js';
import { fixtureFileName, loadFixtures } from './fixtures.js';

describe('fixtureFileName', () => {
  it('slugifies host, path and query', () => {
    expect(fixtureFileName('https://Example.com/')).toBe('example-com.json');
    expect(fixtureFileName('https://docs.foo.dev/a/b?x=1')).toBe('docs-foo-dev-a-b-x-1.json');
  });
});

describe('recorded fixtures', () => {
  it.each(loadFixtures().map((f) => [f.url, f] as const))(
    '%s parses through the real response parser',
    async (_url, fixture) => {
      const result = await new FakeFetcher([fixture]).fetchPage(fixture.url);
      expect(result.markdown.length).toBeGreaterThan(0);
    },
  );
});
