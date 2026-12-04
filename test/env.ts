// Shared by the Vitest setup file and global setup.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://pagewatch:pagewatch@localhost:5432/pagewatch_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
