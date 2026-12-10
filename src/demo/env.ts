/**
 * `.env` preparation for `pnpm demo`: start from `.env.example` and fill in
 * the two values a stranger can't be expected to invent. Never overwrites a
 * value that's already set, and never needs a Context.dev key (demo data is
 * seeded without API calls).
 */
import { randomBytes } from 'node:crypto';

export type Generators = { encryptionKey: () => string; adminPassword: () => string };

export const defaultGenerators: Generators = {
  encryptionKey: () => randomBytes(32).toString('base64'),
  adminPassword: () => randomBytes(18).toString('base64url'),
};

/** The value of KEY= in env-file text, or null when the line is missing. */
export function envValue(text: string, key: string): string | null {
  const m = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
  return m ? m[1]!.trim() : null;
}

function setValue(text: string, key: string, value: string): string {
  const line = new RegExp(`^${key}=.*$`, 'm');
  return line.test(text)
    ? text.replace(line, `${key}=${value}`)
    : `${text.trimEnd()}\n${key}=${value}\n`;
}

export type PreparedEnv = {
  text: string;
  /** Variables this run filled in. */
  filled: Array<'SECRETS_ENCRYPTION_KEY' | 'ADMIN_PASSWORD' | 'REDIS_URL'>;
};

/** REDIS_URL from before docker-compose's Redis required a password. */
export const OLD_DEFAULT_REDIS_URL = 'redis://localhost:6379';
/** The current default: docker-compose's Redis with its default password. */
export const DEFAULT_REDIS_URL = 'redis://:pagewatch@localhost:6379';

/**
 * Fill SECRETS_ENCRYPTION_KEY and ADMIN_PASSWORD when they are empty or
 * missing, and upgrade the old password-less default REDIS_URL (an older .env
 * would otherwise get NOAUTH from docker-compose's Redis). Everything else is
 * left exactly as it is.
 */
export function prepareDemoEnv(text: string, gen: Generators = defaultGenerators): PreparedEnv {
  let out = text;
  const filled: PreparedEnv['filled'] = [];
  if (!envValue(out, 'SECRETS_ENCRYPTION_KEY')) {
    out = setValue(out, 'SECRETS_ENCRYPTION_KEY', gen.encryptionKey());
    filled.push('SECRETS_ENCRYPTION_KEY');
  }
  if (!envValue(out, 'ADMIN_PASSWORD')) {
    out = setValue(out, 'ADMIN_PASSWORD', gen.adminPassword());
    filled.push('ADMIN_PASSWORD');
  }
  const redisPassword = envValue(out, 'REDIS_PASSWORD');
  if (
    envValue(out, 'REDIS_URL') === OLD_DEFAULT_REDIS_URL &&
    (!redisPassword || redisPassword === 'pagewatch')
  ) {
    out = setValue(out, 'REDIS_URL', DEFAULT_REDIS_URL);
    filled.push('REDIS_URL');
  }
  return { text: out, filled };
}
