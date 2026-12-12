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

  it('listens on loopback only unless HOST is set', () => {
    // Fastify binds 'localhost' to every loopback address (127.0.0.1 and ::1).
    expect(parseConfig(valid).HOST).toBe('localhost');
    expect(parseConfig({ ...valid, HOST: '' }).HOST).toBe('localhost');
  });

  it('accepts HOST as localhost or a plain IP address', () => {
    for (const ok of ['0.0.0.0', '::', '127.0.0.1', '::1', '192.168.1.20']) {
      expect(parseConfig({ ...valid, HOST: ok }).HOST, ok).toBe(ok);
    }
  });

  it('refuses a HOST that is not localhost or an IP address', () => {
    for (const bad of ['example.com', '0', '10.0.0.0/8', 'localhost:3000', 'true']) {
      expect(() => parseConfig({ ...valid, HOST: bad }), bad).toThrowError(/HOST/);
    }
  });

  it('trusts no proxy unless TRUST_PROXY is set', () => {
    expect(parseConfig(valid).TRUST_PROXY).toBe(false);
    expect(parseConfig({ ...valid, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(parseConfig({ ...valid, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
  });

  it('parses TRUST_PROXY as a list of proxy addresses', () => {
    expect(parseConfig({ ...valid, TRUST_PROXY: '127.0.0.1' }).TRUST_PROXY).toEqual(['127.0.0.1']);
    expect(
      parseConfig({ ...valid, TRUST_PROXY: '10.0.0.2, 172.16.0.0/12,loopback,::1' }).TRUST_PROXY,
    ).toEqual(['10.0.0.2', '172.16.0.0/12', 'loopback', '::1']);
  });

  it('refuses TRUST_PROXY=true, hop counts and malformed values', () => {
    // Fastify ignores hop counts, so accepting '1' would silently do nothing.
    for (const bad of ['true', '1', '0', 'nginx', '10.0.0.0/99', '10.0.0.1,', 'yes']) {
      expect(() => parseConfig({ ...valid, TRUST_PROXY: bad }), bad).toThrowError(/TRUST_PROXY/);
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
