import { TEST_DATABASE_URL, TEST_REDIS_URL, TEST_SECRETS_KEY } from './env.js';

// Integration tests use the docker-compose Postgres and Redis.
// CONTEXTDEV_API_KEY is a dummy: tests must never call the real API.
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.REDIS_URL = TEST_REDIS_URL;
process.env.CONTEXTDEV_API_KEY = 'ctxt_secret_test_dummy';
process.env.SECRETS_ENCRYPTION_KEY = TEST_SECRETS_KEY;

// Belt and braces: any real network call from a test is a bug.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.includes('context.dev')) {
    throw new Error(`Test tried to call the real Context.dev API: ${url}`);
  }
  return realFetch(input, init);
}) as typeof fetch;
