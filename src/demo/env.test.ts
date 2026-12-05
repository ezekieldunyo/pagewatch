import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseKey } from '../security/secret-box.js';
import { defaultGenerators, envValue, prepareDemoEnv } from './env.js';

const fixed = { encryptionKey: () => 'KEY', adminPassword: () => 'PASSWORD' };

describe('prepareDemoEnv', () => {
  it('fills the encryption key and admin password in .env.example', () => {
    const example = readFileSync('.env.example', 'utf8');
    const { text, filled } = prepareDemoEnv(example, fixed);
    expect(filled).toEqual(['SECRETS_ENCRYPTION_KEY', 'ADMIN_PASSWORD']);
    expect(envValue(text, 'SECRETS_ENCRYPTION_KEY')).toBe('KEY');
    expect(envValue(text, 'ADMIN_PASSWORD')).toBe('PASSWORD');
    // Nothing else changes: same lines apart from the two filled ones.
    const changed = text.split('\n').filter((l, i) => l !== example.split('\n')[i]);
    expect(changed).toEqual(['ADMIN_PASSWORD=PASSWORD', 'SECRETS_ENCRYPTION_KEY=KEY']);
  });

  it('never overwrites values that are already set', () => {
    const env = 'SECRETS_ENCRYPTION_KEY=mine\nADMIN_PASSWORD=also-mine\n';
    expect(prepareDemoEnv(env, fixed)).toEqual({ text: env, filled: [] });
  });

  it('adds lines that are missing entirely', () => {
    const { text } = prepareDemoEnv('NODE_ENV=development\n', fixed);
    expect(envValue(text, 'SECRETS_ENCRYPTION_KEY')).toBe('KEY');
    expect(envValue(text, 'ADMIN_PASSWORD')).toBe('PASSWORD');
  });

  it('generates a valid AES-256 key and a password long enough for the config', () => {
    expect(parseKey(defaultGenerators.encryptionKey())).not.toBeNull();
    expect(defaultGenerators.adminPassword().length).toBeGreaterThanOrEqual(12);
  });
});
