/**
 * Start the real entry points as child processes and check they refuse to
 * run with unsafe production settings. They exit while validating config,
 * before connecting to anything.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, TEST_REDIS_URL, TEST_SECRETS_KEY } from './env.js';

function start(entry: string, env: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', 'tsx', entry], {
    // Values given here win over .env (process.loadEnvFile doesn't override).
    env: {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: TEST_REDIS_URL,
      CONTEXTDEV_API_KEY: 'ctxt_secret_test_dummy',
      SECRETS_ENCRYPTION_KEY: TEST_SECRETS_KEY,
      ...env,
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe.each(['src/server.ts', 'src/worker.ts'])('%s', (entry) => {
  it('refuses to start with DEV_ALLOW_PRIVATE_DESTINATIONS on in production', () => {
    const res = start(entry, {
      NODE_ENV: 'production',
      DEV_ALLOW_PRIVATE_DESTINATIONS: 'true',
      ADMIN_PASSWORD: 'a-long-enough-test-password',
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(
      /DEV_ALLOW_PRIVATE_DESTINATIONS: must not be true when NODE_ENV=production/,
    );
  }, 40_000);
});

describe('src/server.ts', () => {
  it('refuses to start in production without ADMIN_PASSWORD', () => {
    const res = start('src/server.ts', { NODE_ENV: 'production', ADMIN_PASSWORD: '' });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/ADMIN_PASSWORD must be set when NODE_ENV=production/);
  }, 40_000);
});
