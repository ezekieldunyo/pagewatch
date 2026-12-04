# Day 1: project setup, database, Context.dev client

**Goal:** a running skeleton. By tonight you can add a URL with an API call,
and a script can fetch that page once through Context.dev and save the
snapshot to Postgres.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. Scaffold the project
- `pnpm init`, TypeScript strict config, ESLint + Prettier, Vitest.
- Scripts in `package.json`: `dev`, `build`, `start`, `worker`, `test`,
  `lint`, `typecheck`, `db:generate`, `db:migrate`.
- `docker-compose.yml` with Postgres 16 and Redis 7 (named volumes, health
  checks).
- `.gitignore` (node_modules, dist, .env), `.env.example`.
- `src/config.ts`: load env with zod and fail fast with a clear message if
  something is missing. Variables so far: `DATABASE_URL`, `REDIS_URL`,
  `CONTEXTDEV_API_KEY`, `PORT`.
- Commit: `chore: scaffold project`

### 2. Database schema (Drizzle)
Tables:
- `watches`: id (uuid), url, label, interval_minutes (default 60), active
  (bool), created_at, last_checked_at, last_status (`ok` | `error`),
  last_error (text, nullable)
- `snapshots`: id, watch_id (FK), fetched_at, content_markdown, content_hash
  (sha256 of the *normalized* content; for today, just hash the raw markdown),
  raw_response (jsonb, for debugging), latency_ms, credits_used (nullable)
- `changes`: id, watch_id, from_snapshot_id, to_snapshot_id, detected_at,
  summary (text), diff (jsonb). Created now, used on day 3.

Add indexes on `snapshots(watch_id, fetched_at desc)` and
`changes(watch_id, detected_at desc)`. Generate and run the migration.
- Commit: `feat(db): initial schema`

### 3. Context.dev client
- **First, read the real Context.dev docs.** Find the endpoint that turns a URL
  into clean Markdown (and JSON if available), how to authenticate, the error
  format, rate limits, and how credits are reported. Write what you found into
  `docs/contextdev-notes.md` with links to the docs pages. If you can't reach
  the docs, stop and ask the user to paste them.
- `src/contextdev/client.ts`: define an interface:
  ```ts
  interface PageFetcher {
    fetchPage(url: string): Promise<FetchResult>
  }
  type FetchResult = {
    markdown: string
    raw: unknown
    latencyMs: number
    creditsUsed: number | null
  }
  ```
  Implement `ContextDevFetcher` (the real one, using `fetch`, a timeout of 30s,
  and one retry on 5xx or network errors with jittered backoff) and
  `FakeFetcher` (returns fixtures from `src/contextdev/fixtures/`).
- Map API errors to our own typed errors: `RateLimited`, `AuthError`,
  `FetchFailed`, `Timeout`.
- Script `pnpm record-fixture <url>`: calls the real API once and saves the
  response as a fixture JSON. Print a warning that it uses credits.
- Unit tests for the real client using a mocked `fetch` (success, 401, 429,
  500-then-success, timeout). No real API calls in tests.
- Commit: `feat(contextdev): typed client with fake for tests`

### 4. Minimal API
- Fastify server with:
  - `POST /watches` with body `{ url, label?, intervalMinutes? }`, validated by
    zod. For today, only check that the URL is `http(s)` (the full SSRF guard
    comes on day 2).
  - `GET /watches` and `GET /watches/:id` (include the latest snapshot's
    fetched_at and status).
  - `DELETE /watches/:id`
  - `GET /health` (checks the database and Redis).
- Integration tests for each route against the docker-compose Postgres.
- Commit: `feat(api): watches CRUD`

### 5. One-shot fetch script
- `pnpm fetch-once <watchId>`: loads the watch, calls the fetcher, saves a
  snapshot, updates `last_checked_at` / `last_status`.
- Run it **once** against a real page (ask the user which URL; suggest a simple
  docs page) to confirm the whole path works. Record that response as the first
  fixture.
- Commit: `feat: fetch-once script`

## Done when
- [ ] `docker compose up -d && pnpm db:migrate && pnpm dev` starts cleanly
- [ ] `curl -X POST localhost:$PORT/watches ...` creates a watch
- [ ] `pnpm fetch-once <id>` saves a real snapshot
- [ ] `docs/contextdev-notes.md` exists with links to the real docs
- [ ] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass, and tests make zero
      real API calls
- [ ] End-of-day routine from CLAUDE.md done
