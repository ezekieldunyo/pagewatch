import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseKey } from '../security/secret-box.js';
import { DEFAULT_REDIS_URL, defaultGenerators, envValue, prepareDemoEnv } from './env.js';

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

  it('upgrades the old password-less default REDIS_URL, and nothing else', () => {
    const old = 'SECRETS_ENCRYPTION_KEY=k\nADMIN_PASSWORD=p\nREDIS_URL=redis://localhost:6379\n';
    const { text, filled } = prepareDemoEnv(old, fixed);
    expect(filled).toEqual(['REDIS_URL']);
    expect(envValue(text, 'REDIS_URL')).toBe(DEFAULT_REDIS_URL);

    for (const custom of [
      'REDIS_URL=redis://:secret@localhost:6379\n',
      'REDIS_URL=redis://cache.internal:6379\n',
      // A custom compose password: we can't guess the URL, so leave it alone.
      'REDIS_URL=redis://localhost:6379\nREDIS_PASSWORD=other\n',
    ]) {
      const env = `SECRETS_ENCRYPTION_KEY=k\nADMIN_PASSWORD=p\n${custom}`;
      expect(prepareDemoEnv(env, fixed).filled, custom).toEqual([]);
    }
  });

  it('matches the REDIS_URL in .env.example to docker-compose', () => {
    const example = readFileSync('.env.example', 'utf8');
    expect(envValue(example, 'REDIS_URL')).toBe(DEFAULT_REDIS_URL);
    expect(envValue(example, 'REDIS_PASSWORD')).toBe('pagewatch');
    expect(readFileSync('docker-compose.yml', 'utf8')).toContain('${REDIS_PASSWORD:-pagewatch}');
  });

  it('generates a valid AES-256 key and a password long enough for the config', () => {
    expect(parseKey(defaultGenerators.encryptionKey())).not.toBeNull();
    expect(defaultGenerators.adminPassword().length).toBeGreaterThanOrEqual(12);
  });
});
