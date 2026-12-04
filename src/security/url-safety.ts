/**
 * SSRF guard. Every URL a user gives us goes through `assertSafeUrl` before it
 * is stored, and every request our own server makes goes through `safeFetch`.
 *
 * The threat: a user hands us a URL that points at something only our server
 * can reach (cloud metadata at 169.254.169.254, Redis on localhost, an admin
 * panel on 10.0.0.5) and uses our server as a proxy to it.
 *
 * Layers:
 * 1. Parse with the WHATWG URL parser. It already canonicalizes tricky IPv4
 *    spellings (`2130706433`, `0177.0.0.1`, `0x7f.1`, `127.1`) to dotted
 *    decimal, so we check the same address the network stack will use.
 * 2. Scheme, credentials, port and hostname rules.
 * 3. Resolve DNS and reject if ANY address is not public unicast. Checking all
 *    of them matters: an attacker controls their DNS and can return one public
 *    and one private address.
 * 4. `safeFetch` pins the connection to the addresses we checked, so a second
 *    DNS answer (DNS rebinding) can't swap in a private IP between check and
 *    connect. Redirects are followed by hand, re-checking every hop.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress, LookupOneOptions, LookupAllOptions } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

export class UnsafeUrlError extends Error {
  constructor(
    message: string,
    /** Machine-readable reason, e.g. `private_address`, `bad_scheme`. */
    readonly reason: UnsafeReason,
  ) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export type UnsafeReason =
  | 'invalid_url'
  | 'bad_scheme'
  | 'credentials'
  | 'bad_port'
  | 'blocked_hostname'
  | 'private_address'
  | 'dns_failure'
  | 'too_many_redirects'
  | 'response_too_large';

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

export type UrlSafetyOptions = {
  /** Ports a URL may use. Default `[80, 443]`. */
  allowedPorts?: readonly number[];
  /**
   * Development only: allow `localhost`, single-label hosts and private
   * addresses. Never enable in production.
   */
  allowPrivate?: boolean;
  /** DNS resolver. Defaults to the OS resolver (both A and AAAA). Injected in tests. */
  resolve?: Resolver;
  /**
   * Decides whether a resolved address is acceptable. Defaults to
   * `isPublicAddress`. Tests use this to let a local test server through.
   */
  isAllowedAddress?: (address: string) => boolean;
};

const DEFAULT_PORTS = [80, 443] as const;
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal'];

export const systemResolver: Resolver = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

/**
 * True only for globally routable unicast addresses. This is an allowlist:
 * ipaddr.js classifies every special range (loopback, private, link-local,
 * CGNAT, multicast, reserved, documentation, 6to4, Teredo, NAT64, ...) as
 * something other than `unicast`, so anything new or odd is rejected by default.
 */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  let ip = ipaddr.parse(address);
  // ::ffff:127.0.0.1 and friends: judge the embedded IPv4 address.
  if (ip.kind() === 'ipv6' && (ip as ipaddr.IPv6).isIPv4MappedAddress()) {
    ip = (ip as ipaddr.IPv6).toIPv4Address();
  }
  // Transition ranges (6to4, Teredo, NAT64) embed an IPv4 address that could
  // be private. Their range name is never `unicast`, so they're rejected here.
  return ip.range() === 'unicast';
}

/** Strip IPv6 brackets and a trailing root dot (`localhost.` is still localhost). */
function bareHostname(url: URL): string {
  let host = url.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function effectivePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/** Syntactic checks that need no network. Returns the parsed URL and bare hostname. */
function checkSyntax(input: string | URL, opts: UrlSafetyOptions): { url: URL; host: string } {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeUrlError('Not a valid URL', 'invalid_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`Scheme ${url.protocol} is not allowed`, 'bad_scheme');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('URLs with credentials are not allowed', 'credentials');
  }
  const port = effectivePort(url);
  if (!(opts.allowedPorts ?? DEFAULT_PORTS).includes(port)) {
    throw new UnsafeUrlError(`Port ${port} is not allowed`, 'bad_port');
  }

  const host = bareHostname(url);
  if (!host) throw new UnsafeUrlError('URL has no hostname', 'invalid_url');
  if (opts.allowPrivate) return { url, host };

  if (isIP(host) === 0) {
    if (host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
      throw new UnsafeUrlError(`Hostname ${host} is not allowed`, 'blocked_hostname');
    }
    if (!host.includes('.')) {
      throw new UnsafeUrlError(`Single-label hostname ${host} is not allowed`, 'blocked_hostname');
    }
  }
  return { url, host };
}

/**
 * Validate a URL and resolve its hostname. Returns the URL and every address
 * it resolved to, all of which passed the address check.
 */
export async function resolveSafeUrl(
  input: string | URL,
  opts: UrlSafetyOptions = {},
): Promise<{ url: URL; addresses: LookupAddress[] }> {
  const { url, host } = checkSyntax(input, opts);
  const allowed = opts.allowPrivate ? () => true : (opts.isAllowedAddress ?? isPublicAddress);

  // IP literals skip DNS: the URL parser has already canonicalized them.
  const family = isIP(host);
  let addresses: LookupAddress[];
  if (family !== 0) {
    addresses = [{ address: host, family }];
  } else {
    try {
      addresses = await (opts.resolve ?? systemResolver)(host);
    } catch (err) {
      throw new UnsafeUrlError(
        `Could not resolve ${host}: ${err instanceof Error ? err.message : String(err)}`,
        'dns_failure',
      );
    }
    if (addresses.length === 0) {
      throw new UnsafeUrlError(`${host} did not resolve to any address`, 'dns_failure');
    }
  }

  const bad = addresses.find((a) => !allowed(a.address));
  if (bad) {
    throw new UnsafeUrlError(
      `${host} resolves to a non-public address (${bad.address})`,
      'private_address',
    );
  }
  return { url, addresses };
}

/** Throws `UnsafeUrlError` unless the URL is safe for our server to fetch. */
export async function assertSafeUrl(
  input: string | URL,
  opts: UrlSafetyOptions = {},
): Promise<URL> {
  return (await resolveSafeUrl(input, opts)).url;
}

// --- safeFetch ---------------------------------------------------------------

export type SafeFetchOptions = UrlSafetyOptions & {
  /** Max redirects to follow. Default 3. */
  maxRedirects?: number;
  /** Total time budget across all hops, in ms. Default 10s. */
  timeoutMs?: number;
  /** Max response body size, in bytes. Default 1 MiB. */
  maxBytes?: number;
};

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * A `lookup` for net/tls.connect that ignores DNS and answers with addresses
 * we already validated. This is the DNS-rebinding defence: the socket can only
 * ever connect to an address that passed the check.
 */
export function pinnedLookup(addresses: LookupAddress[]) {
  return (
    _hostname: string,
    options: LookupOneOptions | LookupAllOptions | number,
    callback: LookupCallback,
  ): void => {
    const wantFamily = typeof options === 'number' ? options : (options.family ?? 0);
    const familyNum = wantFamily === 'IPv4' ? 4 : wantFamily === 'IPv6' ? 6 : wantFamily;
    const matching = addresses.filter((a) => !familyNum || a.family === familyNum);
    if (matching.length === 0) {
      const err: NodeJS.ErrnoException = new Error('No pinned address for requested family');
      err.code = 'ENOTFOUND';
      callback(err, []);
      return;
    }
    if (typeof options === 'object' && options.all) callback(null, matching);
    else callback(null, matching[0]!.address, matching[0]!.family);
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Fetch a URL from our own server, safely. Use this for every outbound request
 * whose URL a user controls (webhooks). Returns a fully-buffered Response.
 */
export async function safeFetch(
  input: string | URL,
  init: UndiciRequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  let current: string | URL = input;
  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;

  for (let hop = 0; ; hop++) {
    const { url, addresses } = await resolveSafeUrl(current, opts);
    const agent = new Agent({ connect: { lookup: pinnedLookup(addresses) } });
    try {
      const res = await undiciFetch(url, {
        ...init,
        method,
        body,
        signal,
        redirect: 'manual',
        dispatcher: agent,
      });

      const location = res.headers.get('location');
      if (REDIRECT_STATUSES.has(res.status) && location) {
        await res.body?.cancel();
        if (hop >= maxRedirects) {
          throw new UnsafeUrlError(
            `Too many redirects (max ${maxRedirects})`,
            'too_many_redirects',
          );
        }
        // Per the Fetch spec: 303, and 301/302 after a POST, become a bodiless GET.
        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && method === 'POST')
        ) {
          method = 'GET';
          body = undefined;
        }
        current = new URL(location, url);
        continue;
      }

      const bytes = await readLimited(res, maxBytes);
      return new Response(NULL_BODY_STATUSES.has(res.status) ? null : bytes, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers as unknown as Headers,
      });
    } finally {
      await agent.close();
    }
  }
}

async function readLimited(
  res: Awaited<ReturnType<typeof undiciFetch>>,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new UnsafeUrlError(
      `Response is ${declared} bytes, over the ${maxBytes}-byte limit`,
      'response_too_large',
    );
  }
  if (!res.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new UnsafeUrlError(
        `Response exceeded the ${maxBytes}-byte limit`,
        'response_too_large',
      );
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
