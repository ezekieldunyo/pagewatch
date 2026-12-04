import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertSafeUrl,
  isPublicAddress,
  pinnedLookup,
  safeFetch,
  UnsafeUrlError,
  type Resolver,
  type UnsafeReason,
} from './url-safety.js';

const PUBLIC_V4 = '93.184.215.14';
const PUBLIC_V6 = '2606:2800:21f:cb07:6820:80da:af6b:8b2c';

const a = (address: string): LookupAddress => ({ address, family: address.includes(':') ? 6 : 4 });

/** Fake DNS: hostnames not listed fail like NXDOMAIN. Never touches the network. */
function fakeDns(records: Record<string, string[]>): Resolver {
  return async (hostname) => {
    const list = records[hostname];
    if (!list)
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return list.map(a);
  };
}

const dns = fakeDns({
  'example.com': [PUBLIC_V4, PUBLIC_V6],
  'www.example.com': [PUBLIC_V4],
  'v6only.example.com': [PUBLIC_V6],
  'loopback.attacker.test': ['127.0.0.1'],
  'mixed.attacker.test': [PUBLIC_V4, '10.0.0.7'],
  'mixed6.attacker.test': [PUBLIC_V4, '::1'],
  'metadata.attacker.test': ['169.254.169.254'],
  'mapped.attacker.test': ['::ffff:127.0.0.1'],
  'ula.attacker.test': ['fd12:3456::1'],
  'empty.attacker.test': [],
});

async function reasonFor(url: string, opts = {}): Promise<UnsafeReason | 'ok'> {
  try {
    await assertSafeUrl(url, { resolve: dns, ...opts });
    return 'ok';
  } catch (err) {
    if (err instanceof UnsafeUrlError) return err.reason;
    throw err;
  }
}

describe('assertSafeUrl', () => {
  it.each<[string, string, UnsafeReason | 'ok']>([
    // Allowed
    ['plain https', 'https://example.com/page', 'ok'],
    ['plain http', 'http://www.example.com/', 'ok'],
    ['IPv6-only host', 'https://v6only.example.com/', 'ok'],
    ['public IPv4 literal', `http://${PUBLIC_V4}/`, 'ok'],
    ['public IPv6 literal', `http://[${PUBLIC_V6}]/`, 'ok'],
    ['explicit default port', 'https://example.com:443/', 'ok'],
    ['uppercase host', 'https://EXAMPLE.COM/', 'ok'],

    // Schemes
    ['file:', 'file:///etc/passwd', 'bad_scheme'],
    ['gopher:', 'gopher://example.com/_', 'bad_scheme'],
    ['ftp:', 'ftp://example.com/', 'bad_scheme'],
    ['data:', 'data:text/plain,hi', 'bad_scheme'],
    ['javascript:', 'javascript:alert(1)', 'bad_scheme'],
    ['ws:', 'ws://example.com/', 'bad_scheme'],
    ['not a url', 'hello world', 'invalid_url'],

    // Credentials
    ['user:pass@', 'https://user:pass@example.com/', 'credentials'],
    ['user@ only', 'https://user@example.com/', 'credentials'],

    // Ports
    ['port 22', 'http://example.com:22/', 'bad_port'],
    ['port 6379 (Redis)', 'http://example.com:6379/', 'bad_port'],
    ['port 8080', 'http://example.com:8080/', 'bad_port'],

    // Hostnames
    ['localhost', 'http://localhost/', 'blocked_hostname'],
    ['LOCALHOST. with root dot', 'http://LOCALHOST./', 'blocked_hostname'],
    ['*.localhost', 'http://app.localhost/', 'blocked_hostname'],
    ['*.local', 'http://printer.local/', 'blocked_hostname'],
    ['*.internal', 'http://metadata.google.internal/', 'blocked_hostname'],
    ['single label', 'http://intranet/', 'blocked_hostname'],

    // IPv4 literals in private/reserved ranges
    ['127.0.0.1', 'http://127.0.0.1/', 'private_address'],
    ['127.255.255.254', 'http://127.255.255.254/', 'private_address'],
    ['10/8', 'http://10.1.2.3/', 'private_address'],
    ['172.16/12', 'http://172.16.0.1/', 'private_address'],
    ['172.31 edge of 172.16/12', 'http://172.31.255.255/', 'private_address'],
    ['192.168/16', 'http://192.168.1.1/', 'private_address'],
    ['169.254 metadata', 'http://169.254.169.254/latest/meta-data', 'private_address'],
    ['100.64/10 CGNAT', 'http://100.64.0.1/', 'private_address'],
    ['0.0.0.0', 'http://0.0.0.0/', 'private_address'],
    ['0/8', 'http://0.1.2.3/', 'private_address'],
    ['224/4 multicast', 'http://224.0.0.1/', 'private_address'],
    ['240/4 reserved', 'http://240.0.0.1/', 'private_address'],
    ['broadcast', 'http://255.255.255.255/', 'private_address'],

    // Tricky IPv4 encodings (the URL parser canonicalizes them to 127.0.0.1)
    ['decimal', 'http://2130706433/', 'private_address'],
    ['octal', 'http://0177.0.0.1/', 'private_address'],
    ['hex', 'http://0x7f.1/', 'private_address'],
    ['hex full', 'http://0x7f000001/', 'private_address'],
    ['short form', 'http://127.1/', 'private_address'],
    ['decimal metadata', 'http://2852039166/', 'private_address'],

    // IPv6 literals
    ['::1', 'http://[::1]/', 'private_address'],
    ['::1 long form', 'http://[0:0:0:0:0:0:0:1]/', 'private_address'],
    ['::', 'http://[::]/', 'private_address'],
    ['fc00::/7', 'http://[fc00::1]/', 'private_address'],
    ['fd00 (ULA)', 'http://[fd00::abcd]/', 'private_address'],
    ['fe80::/10', 'http://[fe80::1]/', 'private_address'],
    ['::ffff:127.0.0.1', 'http://[::ffff:127.0.0.1]/', 'private_address'],
    ['::ffff:169.254.169.254', 'http://[::ffff:169.254.169.254]/', 'private_address'],
    ['::ffff:10.0.0.1 hex form', 'http://[::ffff:a00:1]/', 'private_address'],
    ['NAT64 of 127.0.0.1', 'http://[64:ff9b::7f00:1]/', 'private_address'],
    ['6to4 of 127.0.0.1', 'http://[2002:7f00:1::]/', 'private_address'],
    ['IPv6 multicast', 'http://[ff02::1]/', 'private_address'],

    // DNS answers
    ['resolves to loopback', 'http://loopback.attacker.test/', 'private_address'],
    ['one of two answers private', 'http://mixed.attacker.test/', 'private_address'],
    ['AAAA answer is ::1', 'http://mixed6.attacker.test/', 'private_address'],
    ['resolves to metadata IP', 'http://metadata.attacker.test/', 'private_address'],
    ['resolves to mapped IPv6', 'http://mapped.attacker.test/', 'private_address'],
    ['resolves to ULA', 'http://ula.attacker.test/', 'private_address'],
    ['NXDOMAIN', 'http://nope.attacker.test/', 'dns_failure'],
    ['empty answer', 'http://empty.attacker.test/', 'dns_failure'],
  ])('%s: %s -> %s', async (_name, url, expected) => {
    expect(await reasonFor(url)).toBe(expected);
  });

  it('allows other ports when configured', async () => {
    expect(await reasonFor('http://example.com:8080/', { allowedPorts: [8080] })).toBe('ok');
    expect(await reasonFor('http://example.com/', { allowedPorts: [8080] })).toBe('bad_port');
  });

  it('allows localhost and private addresses only with allowPrivate (dev)', async () => {
    expect(
      await reasonFor('http://localhost/', {
        allowPrivate: true,
        resolve: fakeDns({ localhost: ['127.0.0.1'] }),
      }),
    ).toBe('ok');
    expect(await reasonFor('http://10.0.0.1/', { allowPrivate: true })).toBe('ok');
    // Scheme and credential rules still apply.
    expect(await reasonFor('file:///etc/passwd', { allowPrivate: true })).toBe('bad_scheme');
  });

  it('returns the normalized URL', async () => {
    const url = await assertSafeUrl('HTTPS://Example.com/a/../b', { resolve: dns });
    expect(url.href).toBe('https://example.com/b');
  });

  it('DNS rebinding: a fresh check sees the second, private answer', async () => {
    // Attacker DNS: public on the first query, private on the next. This is why
    // safeFetch pins the checked address instead of resolving again at connect time.
    const answers = [[PUBLIC_V4], ['127.0.0.1']];
    const rebinding: Resolver = async () => answers.shift()!.map(a);
    await expect(
      assertSafeUrl('http://rebind.attacker.test/', { resolve: rebinding }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeUrl('http://rebind.attacker.test/', { resolve: rebinding }),
    ).rejects.toMatchObject({
      reason: 'private_address',
    });
  });
});

describe('isPublicAddress', () => {
  it.each([
    [PUBLIC_V4, true],
    ['8.8.8.8', true],
    [PUBLIC_V6, true],
    ['::ffff:8.8.8.8', true],
    ['192.0.2.1', false], // TEST-NET-1 (documentation)
    ['198.18.0.1', false], // benchmarking
    ['2001:db8::1', false], // documentation
    ['not-an-ip', false],
  ])('%s -> %s', (ip, expected) => {
    expect(isPublicAddress(ip)).toBe(expected);
  });
});

describe('pinnedLookup', () => {
  const lookup = pinnedLookup([a('203.0.113.10'), a('2001:db8::10')]);
  const call = (opts: Parameters<typeof lookup>[1]) =>
    new Promise<unknown[]>((resolve) =>
      lookup('anything.example', opts, (...args) => resolve(args)),
    );

  it('ignores the hostname and answers with the pinned addresses', async () => {
    expect(await call({ all: true })).toEqual([null, [a('203.0.113.10'), a('2001:db8::10')]]);
    expect(await call({})).toEqual([null, '203.0.113.10', 4]);
    expect(await call({ family: 6 })).toEqual([null, '2001:db8::10', 6]);
  });

  it('fails when no pinned address matches the family', async () => {
    const only4 = pinnedLookup([a('203.0.113.10')]);
    const [err] = await new Promise<unknown[]>((resolve) =>
      only4('x', { family: 6 }, (...args) => resolve(args)),
    );
    expect(err).toMatchObject({ code: 'ENOTFOUND' });
  });
});

describe('safeFetch', () => {
  // A local server stands in for the outside world. In these tests only
  // 127.0.0.1 counts as "public", so the server is reachable but every other
  // private address (metadata IP, 10/8, ...) is still blocked.
  let server: Server;
  let port: number;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(`${req.method} ${req.url}`);
      const url = new URL(req.url!, 'http://x');
      switch (url.pathname) {
        case '/ok':
          res.end('hello');
          break;
        case '/to-metadata':
          res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
          break;
        case '/to-localhost':
          res.writeHead(302, { location: `http://localhost:${port}/ok` }).end();
          break;
        case '/to-decimal-loopback':
          res.writeHead(301, { location: `http://2130706433:${port}/ok` }).end();
          break;
        case '/relative':
          res.writeHead(307, { location: '/ok' }).end();
          break;
        case '/see-other':
          res.writeHead(303, { location: '/ok' }).end();
          break;
        case '/loop':
          res
            .writeHead(302, { location: `/loop?n=${Number(url.searchParams.get('n') ?? 0) + 1}` })
            .end();
          break;
        case '/big':
          res.end('x'.repeat(5000));
          break;
        case '/big-chunked':
          res.write('x'.repeat(3000));
          res.end('x'.repeat(3000));
          break;
        case '/slow':
          setTimeout(() => res.end('late'), 2000);
          break;
        default:
          res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const testOpts = () => ({
    resolve: fakeDns({ 'hooks.example.com': ['127.0.0.1'] }),
    isAllowedAddress: (ip: string) => ip === '127.0.0.1',
    allowedPorts: [80, 443, port],
  });
  const base = () => `http://hooks.example.com:${port}`;

  it('fetches through the pinned address', async () => {
    const res = await safeFetch(`${base()}/ok`, {}, testOpts());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello');
  });

  it('DNS rebinding: connects to the checked IP even if DNS changes after the check', async () => {
    // First answer passes the check; every later answer is private. The connection
    // must use the pinned first answer and never ask DNS again.
    let calls = 0;
    const rebinding: Resolver = async () => {
      calls++;
      return [a(calls === 1 ? '127.0.0.1' : '10.0.0.1')];
    };
    hits.length = 0;
    const res = await safeFetch(`${base()}/ok`, {}, { ...testOpts(), resolve: rebinding });
    expect(await res.text()).toBe('hello');
    expect(calls).toBe(1);
    expect(hits).toEqual(['GET /ok']);
  });

  it('rejects a redirect to the cloud metadata IP', async () => {
    await expect(safeFetch(`${base()}/to-metadata`, {}, testOpts())).rejects.toMatchObject({
      name: 'UnsafeUrlError',
      reason: 'private_address',
    });
  });

  it('rejects a redirect to localhost', async () => {
    await expect(safeFetch(`${base()}/to-localhost`, {}, testOpts())).rejects.toMatchObject({
      reason: 'blocked_hostname',
    });
  });

  it('re-checks redirect targets written as decimal IPs', async () => {
    // 2130706433 is 127.0.0.1, allowed in this test, so this proves the hop was
    // parsed and checked (it reaches /ok) rather than passed through blindly.
    const res = await safeFetch(`${base()}/to-decimal-loopback`, {}, testOpts());
    expect(await res.text()).toBe('hello');
    await expect(
      safeFetch(
        `${base()}/to-decimal-loopback`,
        {},
        { ...testOpts(), isAllowedAddress: () => false },
      ),
    ).rejects.toMatchObject({ reason: 'private_address' });
  });

  it('follows relative redirects', async () => {
    const res = await safeFetch(`${base()}/relative`, {}, testOpts());
    expect(await res.text()).toBe('hello');
  });

  it('turns a POST into a GET on 303', async () => {
    hits.length = 0;
    await safeFetch(`${base()}/see-other`, { method: 'POST', body: '{}' }, testOpts());
    expect(hits).toEqual(['POST /see-other', 'GET /ok']);
  });

  it('stops after 3 redirects', async () => {
    await expect(safeFetch(`${base()}/loop`, {}, testOpts())).rejects.toMatchObject({
      reason: 'too_many_redirects',
    });
  });

  it('enforces the size limit from Content-Length', async () => {
    await expect(
      safeFetch(`${base()}/big`, {}, { ...testOpts(), maxBytes: 1000 }),
    ).rejects.toMatchObject({
      reason: 'response_too_large',
    });
  });

  it('enforces the size limit while streaming', async () => {
    await expect(
      safeFetch(`${base()}/big-chunked`, {}, { ...testOpts(), maxBytes: 4000 }),
    ).rejects.toMatchObject({ reason: 'response_too_large' });
  });

  it('times out', async () => {
    await expect(
      safeFetch(`${base()}/slow`, {}, { ...testOpts(), timeoutMs: 200 }),
    ).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('rejects an unsafe starting URL before connecting', async () => {
    hits.length = 0;
    await expect(safeFetch('http://169.254.169.254/latest/meta-data')).rejects.toMatchObject({
      reason: 'private_address',
    });
    expect(hits).toEqual([]);
  });
});
