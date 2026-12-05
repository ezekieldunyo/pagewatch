import type { Queue } from 'bullmq';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type { Redis } from 'ioredis';
import type { Channels } from '../alerts/deliver.js';
import type { DeliverJobData } from '../alerts/outbox.js';
import type { CreditLedger } from '../credits.js';
import type { Db } from '../db/client.js';
import type { SecretBox } from '../security/secret-box.js';
import type { UrlSafetyOptions } from '../security/url-safety.js';
import { registerAlertRoutes } from './alerts.js';
import { registerHealthRoute } from './health.js';
import { registerHistoryRoutes } from './history.js';
import { ValidationError } from './validation.js';
import { registerWatchRoutes } from './watches.js';

export type AppDeps = {
  db: Db;
  /** Encrypts destination credentials at rest. */
  secrets: SecretBox;
  redis: Redis;
  urlSafety?: UrlSafetyOptions;
  /** When set, GET /health reports today's credit use and remaining budget. */
  credits?: CreditLedger;
  /** URL-safety options for alert destinations. Defaults to the strict ones. */
  destinationUrlSafety?: UrlSafetyOptions;
  /** Alert channels, for POST /destinations/:id/test. */
  channels?: Partial<Channels>;
  /** Alert queue, for POST /deliveries/:id/retry. */
  deliverQueue?: Queue<DeliverJobData>;
};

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
    // Fastify's own client errors (e.g. malformed JSON body) carry a 4xx statusCode.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request', message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal_error', message: 'Internal server error' });
  });

  registerHealthRoute(app, deps.db, deps.redis, deps.credits);
  registerWatchRoutes(app, deps.db, deps.urlSafety);
  registerHistoryRoutes(app, deps.db);
  registerAlertRoutes(app, {
    db: deps.db,
    secrets: deps.secrets,
    urlSafety: deps.destinationUrlSafety,
    channels: deps.channels,
    deliverQueue: deps.deliverQueue,
  });
  return app;
}
