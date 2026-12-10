/**
 * Single-admin authentication for the API and dashboard.
 *
 * - `POST /api/auth/login` checks ADMIN_PASSWORD (constant time) and starts a
 *   session. It's rate-limited per IP.
 * - Sessions live in Redis under the SHA-256 of a random 256-bit token; only
 *   the browser has the token, in an HttpOnly, SameSite=Lax cookie (Secure and
 *   `__Host-` prefixed in production). Logout deletes the Redis key.
 * - Each session records a fingerprint of the admin password it was created
 *   under. Changing ADMIN_PASSWORD and restarting ends every existing session,
 *   so a stolen cookie stops working once the password is rotated.
 * - CSRF: every state-changing request must echo the session's CSRF token in
 *   the `x-csrf-token` header. A cross-site page can't read the token, and
 *   can't set a custom header without a CORS preflight we never allow.
 *
 * `registerAuthGuard` adds an onRequest hook to an encapsulated Fastify
 * context, so it covers every route registered there (however the URL is
 * spelled), unless the route opts out with `config: { public: true }`.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { CSRF_HEADER, LoginInputSchema } from '../shared/api.js';
import { parseOrThrow } from './validation.js';

export const SESSION_TTL_SECONDS = 7 * 24 * 3600;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type AuthOptions = {
  adminPassword: string;
  /** Production: Secure cookie with the `__Host-` prefix. */
  secureCookies: boolean;
  /** Login attempts allowed per IP per minute. */
  loginAttemptsPerMinute?: number;
};

export type SessionData = {
  csrfToken: string;
  createdAt: string;
  /** passwordFingerprint() of the admin password at login. */
  pw: string;
};

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Route needs no session (only the login route). */
    public?: boolean;
  }
  interface FastifyRequest {
    session?: SessionData;
  }
}

/**
 * The admin password for this server. Production requires ADMIN_PASSWORD. In
 * development a random one is generated per start (and printed by the caller)
 * so the API is never open, even on a fresh checkout.
 */
export function resolveAdminPassword(config: Pick<Config, 'NODE_ENV' | 'ADMIN_PASSWORD'>): {
  password: string;
  generated: boolean;
} {
  if (config.ADMIN_PASSWORD) return { password: config.ADMIN_PASSWORD, generated: false };
  if (config.NODE_ENV === 'production') {
    throw new Error(
      'ADMIN_PASSWORD must be set when NODE_ENV=production (at least 12 characters).',
    );
  }
  return { password: randomBytes(12).toString('base64url'), generated: true };
}

export function sessionCookieName(secure: boolean): string {
  // `__Host-` cookies must be Secure, Path=/ and host-only: the browser enforces it.
  return secure ? '__Host-pw_session' : 'pw_session';
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/**
 * A short, slow-to-brute-force fingerprint of the admin password, stored in
 * each session. scrypt (not a plain hash) because it sits in Redis: a leaked
 * Redis dump must not make the password cheap to guess offline. Computed once
 * per process.
 */
export function passwordFingerprint(password: string): string {
  return scryptSync(password, 'pagewatch:session-binding:v1', 16).toString('hex');
}

export class SessionStore {
  /**
   * @param passwordBinding passwordFingerprint() of the current admin
   *   password. Sessions created under another password are treated as absent.
   */
  constructor(
    private readonly redis: Redis,
    private readonly passwordBinding: string,
    private readonly prefix = 'pagewatch:session:',
  ) {}

  private key(token: string): string {
    // Store a hash, so a Redis dump doesn't contain usable session tokens.
    return this.prefix + sha256(token).toString('hex');
  }

  async create(): Promise<{ token: string; session: SessionData }> {
    const token = randomBytes(32).toString('base64url');
    const session: SessionData = {
      csrfToken: randomBytes(32).toString('base64url'),
      createdAt: new Date().toISOString(),
      pw: this.passwordBinding,
    };
    await this.redis.set(this.key(token), JSON.stringify(session), 'EX', SESSION_TTL_SECONDS);
    return { token, session };
  }

  async get(token: string): Promise<SessionData | null> {
    if (token.length > 100) return null;
    const raw = await this.redis.get(this.key(token));
    if (!raw) return null;
    const session = JSON.parse(raw) as Partial<SessionData>;
    // Created under an older password (or before sessions recorded one): end it.
    if (session.pw !== this.passwordBinding || typeof session.csrfToken !== 'string') {
      await this.redis.del(this.key(token));
      return null;
    }
    return session as SessionData;
  }

  async destroy(token: string): Promise<void> {
    await this.redis.del(this.key(token));
  }
}

/**
 * Whether this request carries a valid session cookie. For public routes that
 * show more to a logged-in admin (GET /health); never a substitute for the guard.
 */
export function sessionChecker(store: SessionStore, opts: Pick<AuthOptions, 'secureCookies'>) {
  const cookieName = sessionCookieName(opts.secureCookies);
  return async (req: FastifyRequest): Promise<boolean> => {
    const token = req.cookies[cookieName];
    return token ? (await store.get(token)) !== null : false;
  };
}

const unauthorized = (reply: FastifyReply) =>
  reply.code(401).send({ error: 'unauthorized', message: 'Log in to use the API' });

/** Require a session (and a CSRF token on writes) for every route in `app`'s context. */
export function registerAuthGuard(app: FastifyInstance, store: SessionStore, opts: AuthOptions) {
  const cookieName = sessionCookieName(opts.secureCookies);

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.routeOptions.config.public === true) return;
    const token = req.cookies[cookieName];
    const session = token ? await store.get(token) : null;
    if (!session) return unauthorized(reply);
    if (!SAFE_METHODS.has(req.method)) {
      const header = req.headers[CSRF_HEADER];
      if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
        return reply
          .code(403)
          .send({ error: 'csrf', message: `Missing or wrong ${CSRF_HEADER} header` });
      }
    }
    req.session = session;
  });
}

export function registerAuthRoutes(app: FastifyInstance, store: SessionStore, opts: AuthOptions) {
  const cookieName = sessionCookieName(opts.secureCookies);
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: opts.secureCookies,
  };

  app.post(
    '/auth/login',
    {
      config: {
        public: true,
        rateLimit: { max: opts.loginAttemptsPerMinute ?? 5, timeWindow: '1 minute' },
      },
    },
    async (req, reply) => {
      const { password } = parseOrThrow(LoginInputSchema, req.body);
      if (!safeEqual(password, opts.adminPassword)) {
        req.log.warn('failed admin login');
        return reply.code(401).send({ error: 'invalid_password', message: 'Wrong password' });
      }
      // Drop any session the browser already had, so a login always starts fresh.
      const old = req.cookies[cookieName];
      if (old) await store.destroy(old);
      const { token, session } = await store.create();
      reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: SESSION_TTL_SECONDS });
      return { csrfToken: session.csrfToken };
    },
  );

  app.get('/auth/session', async (req) => ({ csrfToken: req.session!.csrfToken }));

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[cookieName];
    if (token) await store.destroy(token);
    reply.clearCookie(cookieName, cookieOptions);
    return reply.code(204).send();
  });
}
