import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  CONTEXTDEV_API_KEY: 'ctxt_secret_test',
  PORT: '4000',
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
});
