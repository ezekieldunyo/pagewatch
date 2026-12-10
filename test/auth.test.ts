import type { FastifyServerOptions, RouteOptions } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { createHash } from 'node:crypto';
import { passwordFingerprint, resolveAdminPassword, SESSION_TTL_SECONDS } from '../src/api/auth.js';
import { createRedis } from '../src/redis.js';
import { CSRF_HEADER } from '../src/shared/api.js';
import { TEST_ADMIN_PASSWORD, TEST_REDIS_URL } from './env.js';
import { createTestDb, testAppDeps } from './helpers.js';

const { db, close } = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
const apps: ReturnType<typeof buildApp>[] = [];

function makeApp(
  overrides: {
    secureCookies?: boolean;
    loginAttemptsPerMinute?: number;
    adminPassword?: string;
  } = {},
  fastifyOpts: FastifyServerOptions = {},
) {
  const deps = testAppDeps();
  const app = buildApp({ db, redis, ...deps, auth: { ...deps.auth, ...overrides } }, fastifyOpts);
  apps.push(app);
  return app;
}

afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
  redis.disconnect();
  await close();
});

const UUID = '00000000-0000-4000-8000-000000000000';

async function login(app: ReturnType<typeof buildApp>, password = TEST_ADMIN_PASSWORD) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
}

describe('every API route needs a session', () => {
  it('answers 401 on every registered route except login and /health', async () => {
    const app = makeApp();
    const routes: RouteOptions[] = [];
    app.addHook('onRoute', (r) => void routes.push(r));
    await app.ready();

    const methods = (r: RouteOptions) => [r.method].flat().filter((m) => m !== 'HEAD');
    const api = routes.filter((r) => r.url.startsWith('/api/'));
    const publicRoutes = api.filter((r) => r.config?.public === true).map((r) => r.url);
    expect(publicRoutes).toEqual(['/api/auth/login']);

    const checked: string[] = [];
    for (const route of api) {
      if (route.config?.public) continue;
      for (const method of methods(route)) {
        const url = route.url.replace(/:[a-zA-Z]+/g, UUID);
        const res = await app.inject({ method: method as 'GET', url, payload: {} });
        expect(res.statusCode, `${method} ${url}`).toBe(401);
        expect(res.json()).toMatchObject({ error: 'unauthorized' });
        checked.push(`${method} ${route.url}`);
      }
    }
    // Guard against this test passing because it found nothing.
    expect(checked.length).toBeGreaterThanOrEqual(15);
    expect(checked).toContain('POST /api/destinations/:id/test');

    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).not.toBe(401);
  });

  it('protects unknown and oddly spelled API paths too', async () => {
    const app = makeApp();
    for (const url of [
      '/api/nope',
      '/api//watches',
      '/api/watches/../watches',
      '/api/watches?x=1',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect([401, 404], url).toContain(res.statusCode);
      expect(res.body).not.toContain('"watches":[');
    }
  });
});

describe('login and session cookie', () => {
  it('rejects a wrong password', async () => {
    const res = await login(makeApp(), 'wrong-password');
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('sets an HttpOnly, SameSite=Lax session cookie and returns a CSRF token', async () => {
    const res = await login(makeApp());
    expect(res.statusCode).toBe(200);
    expect(res.json().csrfToken).toMatch(/^[\w-]{43}$/);
    const [cookie] = res.cookies;
    expect(cookie).toMatchObject({
      name: 'pw_session',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    });
    expect(cookie!.secure).toBeUndefined();
  });

  it('uses a Secure __Host- cookie in production', async () => {
    const [cookie] = (await login(makeApp({ secureCookies: true }))).cookies;
    expect(cookie).toMatchObject({ name: '__Host-pw_session', secure: true, httpOnly: true });
  });

  it('needs the CSRF header on writes, not on reads', async () => {
    const app = makeApp();
    const res = await login(app);
    const cookie = `pw_session=${res.cookies[0]!.value}`;
    const csrf = res.json().csrfToken as string;

    expect(
      (await app.inject({ method: 'GET', url: '/api/watches', headers: { cookie } })).statusCode,
    ).toBe(200);
    const write = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/watches',
        headers: { cookie, ...headers },
        payload: {},
      });
    expect((await write({})).statusCode).toBe(403);
    expect((await write({ [CSRF_HEADER]: 'forged' })).statusCode).toBe(403);
    // With the token the request reaches validation (400 for the empty body).
    expect((await write({ [CSRF_HEADER]: csrf })).statusCode).toBe(400);
  });

  it('logout ends the session for good', async () => {
    const app = makeApp();
    const res = await login(app);
    const cookie = `pw_session=${res.cookies[0]!.value}`;
    const headers = { cookie, [CSRF_HEADER]: res.json().csrfToken as string };
    expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers })).json()).toEqual(
      { csrfToken: headers[CSRF_HEADER] },
    );
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/logout', headers })).statusCode,
    ).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/watches', headers })).statusCode).toBe(
      401,
    );
  });

  it('stores only a hash of the session token in Redis', async () => {
    const app = makeApp();
    const token = (await login(app)).cookies[0]!.value;
    expect(await redis.exists(`pagewatch:session:${token}`)).toBe(0);
    const keys = await redis.keys('pagewatch:session:*');
    expect(keys.some((k) => k.includes(token))).toBe(false);
  });
});

describe('changing ADMIN_PASSWORD', () => {
  const NEW_PASSWORD = 'a-brand-new-password-456';
  const sessionKey = (token: string) =>
    `pagewatch:session:${createHash('sha256').update(token).digest('hex')}`;

  it('ends sessions created under the old password', async () => {
    const token = (await login(makeApp())).cookies[0]!.value;
    const cookie = `pw_session=${token}`;
    // Same password after a restart: the session still works.
    expect(
      (await makeApp().inject({ method: 'GET', url: '/api/watches', headers: { cookie } }))
        .statusCode,
    ).toBe(200);
    // New password: the old cookie is refused and its Redis key is gone.
    const rotated = makeApp({ adminPassword: NEW_PASSWORD });
    expect(
      (await rotated.inject({ method: 'GET', url: '/api/watches', headers: { cookie } }))
        .statusCode,
    ).toBe(401);
    expect(await redis.exists(sessionKey(token))).toBe(0);
    // And logging in with the new password works.
    expect((await login(rotated, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('refuses sessions stored before they recorded a password', async () => {
    const token = 'legacy-session-token';
    await redis.set(
      sessionKey(token),
      JSON.stringify({ csrfToken: 'x', createdAt: new Date().toISOString() }),
      'EX',
      60,
    );
    const res = await makeApp().inject({
      method: 'GET',
      url: '/api/watches',
      headers: { cookie: `pw_session=${token}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('stores a fingerprint, not the password, in Redis', async () => {
    const token = (await login(makeApp())).cookies[0]!.value;
    const raw = (await redis.get(sessionKey(token)))!;
    expect(raw).not.toContain(TEST_ADMIN_PASSWORD);
    expect(JSON.parse(raw).pw).toBe(passwordFingerprint(TEST_ADMIN_PASSWORD));
    expect(passwordFingerprint(TEST_ADMIN_PASSWORD)).not.toBe(passwordFingerprint(NEW_PASSWORD));
  });
});

describe('login rate limit', () => {
  it('allows 5 attempts per minute per IP, then answers 429', async () => {
    const app = makeApp({ loginAttemptsPerMinute: 5 });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login(app, `wrong-${i}`)).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    // Even the right password is refused until the window passes.
    const res = await login(app);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: 'rate_limited' });
  });
});

describe('login rate limit behind a reverse proxy', () => {
  const PROXY = '10.0.0.2';
  const loginVia = (app: ReturnType<typeof buildApp>, client: string, password: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password },
      remoteAddress: PROXY,
      headers: { 'x-forwarded-for': client },
    });

  it("without TRUST_PROXY, every client shares the proxy's limit (one attacker locks all out)", async () => {
    const app = makeApp({ loginAttemptsPerMinute: 3 });
    for (let i = 0; i < 3; i++) await loginVia(app, '203.0.113.66', 'wrong-password');
    expect((await loginVia(app, '198.51.100.7', TEST_ADMIN_PASSWORD)).statusCode).toBe(429);
  });

  it('with TRUST_PROXY, each client gets its own limit', async () => {
    const app = makeApp({ loginAttemptsPerMinute: 3 }, { trustProxy: [PROXY] });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      codes.push((await loginVia(app, '203.0.113.66', 'wrong-password')).statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 429]);
    expect((await loginVia(app, '198.51.100.7', TEST_ADMIN_PASSWORD)).statusCode).toBe(200);
  });

  it('only trusts the configured proxy, so a direct client cannot pick its own IP', async () => {
    const app = makeApp({ loginAttemptsPerMinute: 3 }, { trustProxy: [PROXY] });
    // Same app setup as above, but the request comes straight from the attacker.
    const direct = (fakeIp: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'wrong-password' },
        remoteAddress: '203.0.113.66',
        headers: { 'x-forwarded-for': fakeIp },
      });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await direct(`192.0.2.${i}`)).statusCode);
    expect(codes).toEqual([401, 401, 401, 429]);
  });
});

describe('security headers', () => {
  it('sends a strict CSP and the usual helmet headers', async () => {
    const res = await makeApp().inject({ method: 'GET', url: '/health' });
    const csp = res.headers['content-security-policy'] as string;
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain('unsafe-inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('adds HSTS in production', async () => {
    const res = await makeApp({ secureCookies: true }).inject({ method: 'GET', url: '/health' });
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  });
});

describe('resolveAdminPassword', () => {
  it('requires ADMIN_PASSWORD in production', () => {
    expect(() => resolveAdminPassword({ NODE_ENV: 'production' })).toThrow(/ADMIN_PASSWORD/);
    expect(
      resolveAdminPassword({ NODE_ENV: 'production', ADMIN_PASSWORD: 'x'.repeat(12) }),
    ).toEqual({ password: 'x'.repeat(12), generated: false });
  });

  it('generates a random one per start in development', () => {
    const a = resolveAdminPassword({ NODE_ENV: 'development' });
    const b = resolveAdminPassword({ NODE_ENV: 'development' });
    expect(a.generated).toBe(true);
    expect(a.password).toHaveLength(16);
    expect(a.password).not.toBe(b.password);
  });
});
