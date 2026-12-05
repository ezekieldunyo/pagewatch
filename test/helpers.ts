import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../src/api/app.js';
import { createDb } from '../src/db/client.js';
import { SecretBox } from '../src/security/secret-box.js';
import { CSRF_HEADER } from '../src/shared/api.js';
import { TEST_ADMIN_PASSWORD, TEST_DATABASE_URL, TEST_SECRETS_KEY } from './env.js';

/** The SecretBox every test uses, with the fixed test key. */
export const testSecrets = SecretBox.fromBase64(TEST_SECRETS_KEY);

/**
 * The parts of AppDeps every test app needs. Each call gets its own
 * rate-limit namespace, so counters from other tests (or earlier runs within
 * the same minute) don't leak in.
 */
export function testAppDeps(): Pick<AppDeps, 'secrets' | 'auth' | 'rateLimitNamespace'> {
  return {
    secrets: testSecrets,
    auth: { adminPassword: TEST_ADMIN_PASSWORD, secureCookies: false },
    rateLimitNamespace: `pagewatch-test:rl:${randomUUID()}:`,
  };
}

type InjectInput = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  url: string;
  payload?: object | string;
  headers?: Record<string, string>;
};

/** Log in once, then send every request with the session cookie and CSRF header. */
export function authed(app: FastifyInstance) {
  let creds: { cookie: string; csrf: string } | undefined;
  return async (req: InjectInput) => {
    if (!creds) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: TEST_ADMIN_PASSWORD },
      });
      if (res.statusCode !== 200) throw new Error(`test login failed: ${res.statusCode}`);
      const cookie = res.cookies[0]!;
      creds = { cookie: `${cookie.name}=${cookie.value}`, csrf: res.json().csrfToken };
    }
    return app.inject({
      ...req,
      headers: { cookie: creds.cookie, [CSRF_HEADER]: creds.csrf, ...req.headers },
    });
  };
}

export function createTestDb() {
  const handle = createDb(TEST_DATABASE_URL);
  return {
    ...handle,
    reset: () =>
      handle.db.execute(
        sql`truncate table deliveries, destinations, changes, snapshots, watch_noise, watches cascade`,
      ),
  };
}
