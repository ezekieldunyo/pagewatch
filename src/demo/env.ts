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
  filled: Array<'SECRETS_ENCRYPTION_KEY' | 'ADMIN_PASSWORD'>;
};

/**
 * Fill SECRETS_ENCRYPTION_KEY and ADMIN_PASSWORD when they are empty or
 * missing. Everything else is left exactly as it is.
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
  return { text: out, filled };
}
