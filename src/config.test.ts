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
    expect(parseConfig(valid)).toEqual({ ...valid, PORT: 4000 });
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
