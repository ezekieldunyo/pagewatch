// Shared by the Vitest setup file and global setup.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://pagewatch:pagewatch@localhost:5432/pagewatch_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:pagewatch@localhost:6379/1';
/** A fixed AES-256 key for tests (32 bytes of 0x2a, base64). Never a real key. */
export const TEST_SECRETS_KEY = Buffer.alloc(32, 0x2a).toString('base64');
/** Admin password the test apps are built with. */
export const TEST_ADMIN_PASSWORD = 'test-admin-password-123';
