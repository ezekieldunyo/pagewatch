import { existsSync } from 'node:fs';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { parseKey } from './security/secret-box.js';

/** Named ranges proxy-addr (Fastify's trustProxy) understands. */
const PROXY_RANGE_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * Dotted-quad IPv4 or IPv6 only. ipaddr.js also accepts odd IPv4 spellings
 * (`1` is 0.0.0.1), and someone typing a hop count must get an error, not a
 * proxy at 0.0.0.1.
 */
function isPlainIp(address: string): boolean {
  return ipaddr.IPv4.isValidFourPartDecimal(address) || ipaddr.IPv6.isValid(address);
}

function isProxyAddress(entry: string): boolean {
  if (PROXY_RANGE_NAMES.has(entry)) return true;
  const [address = '', bits, ...rest] = entry.split('/');
  if (!isPlainIp(address) || rest.length > 0) return false;
  if (bits === undefined) return true;
  try {
    ipaddr.parseCIDR(entry);
    return true;
  } catch {
    return false;
  }
}

/**
 * TRUST_PROXY: which reverse proxies may set X-Forwarded-For. It decides the
 * client IP that the login rate limit counts against. Unset means "no proxy":
 * the socket address is the client.
 *
 * The value is comma-separated proxy addresses/CIDRs, or the named ranges
 * loopback/linklocal/uniquelocal. Only a request whose socket peer is one of
 * them may name the client in X-Forwarded-For.
 *
 * `true` (trust everyone) is refused: anyone who can reach the server directly
 * could then pick their own IP and dodge the login rate limit. Hop counts are
 * refused too: Fastify deliberately ignores them, since a hop count can't tell
 * a proxy from a direct client.
 */
const TrustProxy = z.preprocess(
  (v) => (v === '' || v === undefined || v === 'false' ? false : v),
  z.union([
    z.literal(false),
    z
      .string()
      .transform((v) => v.split(',').map((s) => s.trim()))
      .refine((list) => list.every(isProxyAddress), {
        message:
          'must be comma-separated proxy IPs/CIDRs (or loopback, linklocal, uniquelocal); ' +
          'true and hop counts are not supported',
      }),
  ]),
);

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
    // Address the API server listens on. Loopback by default, so a laptop
    // install isn't reachable from the network; 0.0.0.0 or :: to listen on
    // every interface (in a container, or with the proxy on another host).
    HOST: z.preprocess(
      (v) => (v === '' || v === undefined ? 'localhost' : v),
      z.string().refine((v) => v === 'localhost' || isPlainIp(v), {
        message: 'must be localhost or an IP address (0.0.0.0 or :: for every interface)',
      }),
    ),
    // Reverse proxies allowed to set X-Forwarded-For (see TrustProxy above).
    TRUST_PROXY: TrustProxy,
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
