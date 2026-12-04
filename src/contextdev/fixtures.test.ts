import { describe, expect, it } from 'vitest';
import { fixtureFileName } from './fixtures.js';

describe('fixtureFileName', () => {
  it('slugifies host, path and query', () => {
    expect(fixtureFileName('https://Example.com/')).toBe('example-com.json');
    expect(fixtureFileName('https://docs.foo.dev/a/b?x=1')).toBe('docs-foo-dev-a-b-x-1.json');
  });
});
