import { existsSync } from 'node:fs';
import { z } from 'zod';
import { parseKey } from './security/secret-box.js';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // Separate database for day-6 benchmark runs (`pnpm bench:*`). Optional:
    // defaults to DATABASE_URL with the database name pagewatch_bench.
    BENCH_DATABASE_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^postgres(ql)?$/ }).optional(),
    ),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    CONTEXTDEV_API_KEY: z.string().min(1),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // Crawl jobs one worker process runs at once.
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(2),
    // Context.dev limits across ALL worker processes (free plan: 2 concurrent, 10/min).
    CONTEXTDEV_MAX_CONCURRENT: z.coerce.number().int().min(1).max(500).default(2),
    CONTEXTDEV_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(10),
    // Politeness: crawl jobs allowed at once against the same hostname.
    PER_HOST_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(1),
    // Max Context.dev credits the scheduler may spend per UTC day.
    DAILY_CREDIT_BUDGET: z.coerce.number().int().min(0).default(30),
    // Base URL of this instance, used for diff links in alerts.
    PUBLIC_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000'),
    // Alert deliveries one worker process sends at once.
    DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    // SMTP server for email alerts. Defaults to Mailpit from docker-compose.
    SMTP_URL: z.url({ protocol: /^smtps?$/ }).default('smtp://localhost:1025'),
    // From address for email alerts.
    EMAIL_FROM: z.string().min(3).max(320).default('Pagewatch <pagewatch@localhost>'),
    // DEV ONLY: let alert destinations use localhost, private addresses and any port.
    DEV_ALLOW_PRIVATE_DESTINATIONS: z.stringbool().default(false),
    // Dashboard/API password for the single admin user. Required in production
    // (the server refuses to start without it); empty means "not set".
    ADMIN_PASSWORD: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.string().min(12, 'must be at least 12 characters').max(1024).optional(),
    ),
    // AES-256-GCM key for webhook secrets and Slack URLs at rest: 32 bytes, base64.
    SECRETS_ENCRYPTION_KEY: z.string().refine((v) => parseKey(v) !== null, {
      message:
        'must be 32 random bytes, base64-encoded. Generate one with: ' +
        `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    }),
  })
  .superRefine((env, ctx) => {
    // The SSRF guard for destinations must never be off on a real deployment.
    if (env.NODE_ENV === 'production' && env.DEV_ALLOW_PRIVATE_DESTINATIONS) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_ALLOW_PRIVATE_DESTINATIONS'],
        message: 'must not be true when NODE_ENV=production (it turns off SSRF protection)',
      });
    }
  });

export type Config = z.infer<typeof EnvSchema>;

/**
 * Parse and validate environment variables. Throws one error that lists every
 * problem, so a misconfigured deploy fails at startup instead of mid-request.
 */
export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(
      `Invalid environment configuration:\n${problems}\n` +
        'Copy .env.example to .env and fill in the missing values.',
    );
  }
  return result.data;
}

let cached: Config | undefined;

/** Load `.env` (if present) into process.env, then validate. Cached after the first call. */
export function loadConfig(): Config {
  if (cached) return cached;
  if (existsSync('.env')) process.loadEnvFile('.env');
  cached = parseConfig(process.env);
  return cached;
}
