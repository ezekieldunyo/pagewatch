import { describe, expect, it } from 'vitest';
import { checkRobots, isAllowed, parseRobots } from './robots.js';

const ROBOTS = `
# comment
User-agent: GPTBot
User-agent: CCBot
Disallow: /

User-agent: *
Disallow: /admin
Disallow: /search
Allow: /search/about
Disallow: /*.pdf$
Disallow:
`;

describe('robots.txt rules', () => {
  const groups = parseRobots(ROBOTS);

  it('applies the * group to unknown agents', () => {
    expect(isAllowed(groups, '*', '/docs/page')).toBe(true);
    expect(isAllowed(groups, '*', '/admin/users')).toBe(false);
    expect(isAllowed(groups, '*', '/search?q=x')).toBe(false);
  });

  it('lets the longest match win, Allow on a tie', () => {
    expect(isAllowed(groups, '*', '/search/about')).toBe(true);
    const tie = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a');
    expect(isAllowed(tie, '*', '/a')).toBe(true);
  });

  it('supports * and $', () => {
    expect(isAllowed(groups, '*', '/files/x.pdf')).toBe(false);
    expect(isAllowed(groups, '*', '/files/x.pdf?download=1')).toBe(true);
  });

  it('uses an agent-specific group (consecutive User-agent lines share one)', () => {
    expect(isAllowed(groups, 'CCBot/2.0', '/docs')).toBe(false);
    expect(isAllowed(groups, 'GPTBot', '/docs')).toBe(false);
  });

  it('allows everything with no rules', () => {
    expect(isAllowed(parseRobots(''), '*', '/x')).toBe(true);
  });
});

describe('checkRobots', () => {
  const respond = (status: number, body = '') =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  it('treats a 404 as no rules and a 5xx as disallowed', async () => {
    expect(await checkRobots('https://a.test/x', ['*'], respond(404))).toMatchObject({
      allowed: true,
    });
    expect(await checkRobots('https://a.test/x', ['*'], respond(503))).toMatchObject({
      allowed: false,
      reason: 'robots_unreachable',
    });
  });

  it('checks the path with its query string', async () => {
    const f = respond(200, 'User-agent: *\nDisallow: /?q=');
    expect(await checkRobots('https://a.test/?q=crawler', ['*'], f)).toMatchObject({
      allowed: false,
    });
  });
});
