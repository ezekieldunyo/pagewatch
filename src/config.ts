import { existsSync } from 'node:fs';
import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  CONTEXTDEV_API_KEY: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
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
