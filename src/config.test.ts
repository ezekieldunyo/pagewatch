import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  CONTEXTDEV_API_KEY: 'ctxt_secret_test',
  PORT: '4000',
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};

describe('parseConfig', () => {
  it('parses a valid environment and coerces PORT', () => {
    expect(parseConfig(valid)).toMatchObject({ ...valid, PORT: 4000 });
  });

  it('defaults crawl limits to the Context.dev free plan', () => {
    expect(parseConfig(valid)).toMatchObject({
      WORKER_CONCURRENCY: 2,
      CONTEXTDEV_MAX_CONCURRENT: 2,
      CONTEXTDEV_REQUESTS_PER_MINUTE: 10,
    });
  });

  it('defaults the daily credit budget to 30', () => {
    expect(parseConfig(valid).DAILY_CREDIT_BUDGET).toBe(30);
  });

  it('rejects a zero concurrency', () => {
    expect(() => parseConfig({ ...valid, WORKER_CONCURRENCY: '0' })).toThrowError(
      /WORKER_CONCURRENCY/,
    );
  });

  it('defaults PORT to 3000', () => {
    const { PORT: _port, ...rest } = valid;
    expect(parseConfig(rest).PORT).toBe(3000);
  });

  it('lists every missing variable in one error', () => {
    expect(() => parseConfig({})).toThrowError(
      /DATABASE_URL[\s\S]*REDIS_URL[\s\S]*CONTEXTDEV_API_KEY/,
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => parseConfig({ ...valid, DATABASE_URL: 'mysql://x/y' })).toThrowError(
      /DATABASE_URL/,
    );
  });

  it('requires SECRETS_ENCRYPTION_KEY to be 32 bytes of base64', () => {
    const { SECRETS_ENCRYPTION_KEY: _key, ...rest } = valid;
    expect(() => parseConfig(rest)).toThrowError(/SECRETS_ENCRYPTION_KEY/);
    for (const bad of ['short', Buffer.alloc(16).toString('base64'), 'x'.repeat(44)]) {
      expect(() => parseConfig({ ...valid, SECRETS_ENCRYPTION_KEY: bad })).toThrowError(
        /SECRETS_ENCRYPTION_KEY: must be 32 random bytes/,
      );
    }
  });

  it('refuses DEV_ALLOW_PRIVATE_DESTINATIONS in production', () => {
    expect(() =>
      parseConfig({ ...valid, NODE_ENV: 'production', DEV_ALLOW_PRIVATE_DESTINATIONS: 'true' }),
    ).toThrowError(/DEV_ALLOW_PRIVATE_DESTINATIONS: must not be true when NODE_ENV=production/);
    expect(
      parseConfig({ ...valid, NODE_ENV: 'development', DEV_ALLOW_PRIVATE_DESTINATIONS: 'true' })
        .DEV_ALLOW_PRIVATE_DESTINATIONS,
    ).toBe(true);
    expect(parseConfig({ ...valid, NODE_ENV: 'production' }).NODE_ENV).toBe('production');
  });
});
