// Test defaults. Integration tests use the docker-compose Postgres and Redis.
// CONTEXTDEV_API_KEY is a dummy: tests must never call the real API.
process.env.DATABASE_URL ??= 'postgres://pagewatch:pagewatch@localhost:5432/pagewatch_test';
process.env.REDIS_URL ??= 'redis://localhost:6379/1';
process.env.CONTEXTDEV_API_KEY = 'ctxt_secret_test_dummy';
