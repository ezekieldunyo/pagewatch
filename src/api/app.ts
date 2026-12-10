import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type { Queue } from 'bullmq';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Redis } from 'ioredis';
import type { Channels } from '../alerts/deliver.js';
import type { DeliverJobData } from '../alerts/outbox.js';
import type { CreditLedger } from '../credits.js';
import type { Db } from '../db/client.js';
import type { CrawlJobData } from '../queue.js';
import type { SecretBox } from '../security/secret-box.js';
import type { UrlSafetyOptions } from '../security/url-safety.js';
import { API_PREFIX } from '../shared/api.js';
import { registerAlertRoutes } from './alerts.js';
import {
  passwordFingerprint,
  registerAuthGuard,
  registerAuthRoutes,
  sessionChecker,
  SessionStore,
  type AuthOptions,
} from './auth.js';
import { registerHealthRoute } from './health.js';
import { registerHistoryRoutes } from './history.js';
import { ValidationError } from './validation.js';
import { registerWatchRoutes } from './watches.js';

export type AppDeps = {
  db: Db;
  redis: Redis;
  /** Encrypts destination credentials at rest. */
  secrets: SecretBox;
  auth: AuthOptions;
  urlSafety?: UrlSafetyOptions;
  /** When set, GET /health reports today's credit use and remaining budget. */
  credits?: CreditLedger;
  /** URL-safety options for alert destinations. Defaults to the strict ones. */
  destinationUrlSafety?: UrlSafetyOptions;
  /** Alert channels, for POST /destinations/:id/test. */
  channels?: Partial<Channels>;
  /** Alert queue, for POST /deliveries/:id/retry. */
  deliverQueue?: Queue<DeliverJobData>;
  /** Crawl queue, for POST /watches/:id/check. */
  crawlQueue?: Queue<CrawlJobData>;
  /** Built dashboard (web/dist). Served with an SPA fallback when it exists. */
  webRoot?: string;
  /** Redis key prefix for rate-limit counters (tests use their own). */
  rateLimitNamespace?: string;
};

/** Strict CSP: the built dashboard loads only its own scripts and styles, no inline code. */
function helmetOptions(secure: boolean) {
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(secure ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    // HSTS only makes sense over HTTPS; on http://localhost it would be ignored or harmful.
    hsts: secure ? { maxAge: 180 * 24 * 3600, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
  };
}

export function buildApp(deps: AppDeps, opts: FastifyServerOptions = {}) {
  const app = Fastify(opts);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ValidationError) {
      return reply.code(400).send({
        error: 'validation_error',
        message: 'Invalid request',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    // Fastify's own client errors (malformed JSON, rate limit) carry a 4xx statusCode.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      const error = status === 429 ? 'rate_limited' : 'bad_request';
      return reply.code(status).send({ error, message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal_error', message: 'Internal server error' });
  });

  void app.register(fastifyHelmet, helmetOptions(deps.auth.secureCookies));
  void app.register(fastifyCookie);
  // Opt-in per route (login, test sends, check now). Counters live in Redis,
  // so limits hold across server processes.
  void app.register(fastifyRateLimit, {
    global: false,
    redis: deps.redis,
    nameSpace: deps.rateLimitNamespace ?? 'pagewatch:ratelimit:',
    skipOnError: false,
  });

  const store = new SessionStore(deps.redis, passwordFingerprint(deps.auth.adminPassword));

  // Public: load balancers and docker healthchecks call it without a session.
  // Credit numbers are shown only to a logged-in admin.
  registerHealthRoute(app, deps.db, deps.redis, deps.credits, sessionChecker(store, deps.auth));

  // Everything else lives under /api, behind the session guard.
  void app.register(
    async (api: FastifyInstance) => {
      registerAuthGuard(api, store, deps.auth);
      registerAuthRoutes(api, store, deps.auth);
      registerWatchRoutes(api, {
        db: deps.db,
        urlSafety: deps.urlSafety,
        crawlQueue: deps.crawlQueue,
        credits: deps.credits,
      });
      registerHistoryRoutes(api, deps.db);
      registerAlertRoutes(api, {
        db: deps.db,
        secrets: deps.secrets,
        urlSafety: deps.destinationUrlSafety,
        channels: deps.channels,
        deliverQueue: deps.deliverQueue,
      });
      api.setNotFoundHandler((req, reply) =>
        reply.code(404).send({ error: 'not_found', message: `No route ${req.method} ${req.url}` }),
      );
    },
    { prefix: API_PREFIX },
  );

  if (deps.webRoot && existsSync(join(deps.webRoot, 'index.html'))) {
    const webRoot = deps.webRoot;
    void app.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      index: false,
      setHeaders: (res, path) => {
        // Vite puts a content hash in every asset name, so they never change.
        if (path.includes(`${join('assets', '')}`)) {
          res.header('cache-control', 'public, max-age=31536000, immutable');
        }
      },
    });
    // Client-side routes (/watches/:id, /changes/:id, ...) all get index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) {
        return reply.header('cache-control', 'no-cache').sendFile('index.html', webRoot);
      }
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    });
  }

  return app;
}
