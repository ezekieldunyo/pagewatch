# Progress log

Claude Code appends one section here at the end of each day (see CLAUDE.md).

## Status

| Day | Focus                                       | Status      |
| --- | ------------------------------------------- | ----------- |
| 1   | Project setup, database, Context.dev client | done        |
| 2   | Queue, scheduler, crawl worker, URL safety  | not started |
| 3   | Normalization and change detection          | not started |
| 4   | Alerts: webhooks, Slack, email              | not started |
| 5   | Dashboard                                   | not started |
| 6   | Measurements and write-up                   | not started |
| 7   | Polish, demo, launch                        | not started |

## Notes for later

- **Day 2 (worker):** the free plan allows 2 concurrent requests and 10
  requests/minute per org. Set BullMQ concurrency to 2 and add a limiter. On
  `RateLimited`, back off by `retryAfterSeconds`. On 402 `USAGE_EXCEEDED`,
  pause the queue instead of retrying.
- **Day 2 (worker):** `src/worker.ts` is a placeholder that exits 1.
  `takeSnapshot()` in `src/crawl/snapshot.ts` is ready to call from the job.
- **Day 2 (SSRF):** `POST /watches` only checks for http(s) today. Route it
  through `src/security/url-safety.ts`.
- **Day 3 (noise):** even with `mainContentOnly`, the quickstart snapshot
  contains UI text like "Copy pageCopy page" and "Was this page helpful?
  YesNo". Good first normalization cases. `sharedParams.excludeSelectors`
  (up to 50 CSS selectors) could filter per site at the source.
- **Day 3 (hash):** `contentHash()` hashes raw markdown. Switch it to
  normalized content.
- **Day 6 (write-up):** Context.dev has its own `POST /monitors` API. Worth a
  paragraph in REPORT.md on how Pagewatch differs (self-hosted, own noise
  rules, own alert channels) or whether to build on it.
- **Any day:** `GET /v1/org/usage` returns the credit balance. A
  `pnpm credits` script would help track the budget.

---

<!-- Daily entries go below this line -->

## Day 1 (2026-12-04): setup, database, Context.dev client

### Built

- **Scaffold:** pnpm, strict TypeScript (NodeNext ESM), ESLint (flat config,
  typescript-eslint) + Prettier, Vitest. `docker-compose.yml` runs Postgres 16
  and Redis 7 with named volumes and health checks. `src/config.ts` validates
  env with zod and lists every bad or missing variable in one error.
- **Database (Drizzle):** `watches`, `snapshots`, `changes`, with
  `snapshots(watch_id, fetched_at desc)` and `changes(watch_id, detected_at
desc)` indexes. FKs cascade on delete. Migration
  `drizzle/0000_initial_schema.sql`.
- **Context.dev client (`src/contextdev/`):** `PageFetcher` interface.
  `ContextDevFetcher` calls `POST /v1/web/scrape`, with a 30s timeout and one
  jittered retry on 5xx or network errors. It maps errors to `AuthError`
  (401/403), `RateLimited` (429, with `Retry-After`), `Timeout` (our abort or
  their 408) and `FetchFailed` (everything else, including 402 and a 200 whose
  markdown output failed). `FakeFetcher` serves fixtures through the same
  parser. `pnpm record-fixture <url>` saves a real response.
- **API (Fastify):** `POST/GET /watches`, `GET/DELETE /watches/:id`, and
  `GET /health` (checks Postgres and Redis, 503 if either is down). Watch
  responses include `latestSnapshotAt` and `lastStatus`.
- **fetch-once:** `pnpm fetch-once <watchId>` uses `takeSnapshot()` to save a
  snapshot (sha256 of raw markdown) and set `last_checked_at` and
  `last_status`/`last_error`.
- **First real fetch:** `https://docs.context.dev/quickstart`: 9,602 chars of
  markdown, 1,481 ms, **1 credit** (999 left). Saved as
  `src/contextdev/fixtures/docs-context-dev-quickstart.json`, exported from the
  stored snapshot rather than a second API call.
- **Tests:** 39 (config, client with mocked fetch, fixtures, API integration,
  snapshot integration). Integration tests use an auto-created
  `pagewatch_test` database. `test/setup.ts` makes any request to context.dev
  from a test throw.

### Decisions

- **`maxAgeMs: 0`:** Context.dev caches pages for 3 days by default, which
  would hide changes from a monitor.
- **`mainContentOnly: true`:** less nav/footer noise for diffing.
- **Plain `fetch`, not the `context.dev` SDK:** exact control over timeout and
  retry, and easy to mock. The SDK retries 429s by itself, which would fight
  the queue's backoff.
- **Server-side `timeoutOpts`:** set to 25s (our 30s minus 5s), so slow pages
  come back as a classifiable 408.
- **No retry on 429:** rate limits are the queue's job (day 2).
- **402 as `FetchFailed`:** with `errorCode: 'USAGE_EXCEEDED'`. The day file's
  four error types don't include an out-of-credits one.
- **URLs stored normalized** (`URL.href`). `intervalMinutes` must be 5 to
  43,200, to protect the credit budget.
- **TypeScript pinned to 6.0:** TS 7 is out, but typescript-eslint doesn't
  support it yet. Revisit when it does.
- **Scaffolding dependencies:** postgres (postgres.js driver for Drizzle),
  ioredis (Redis health check; BullMQ uses it too), tsx, drizzle-kit, globals
  and eslint-config-prettier, all implied by the stack.

### Known issues

- Two commits went in before lint passed (fixed in `ccbb6c6` and `244e91a`).
- A Docker Desktop auto-update stopped the containers mid-session. If tests
  fail with "Could not reach Postgres", run `docker compose up -d --wait`.
- On this Windows machine, pnpm is installed through `corepack enable
--install-directory ~/bin pnpm`, because `C:\Program Files\nodejs` isn't
  writable.

### Done when

- [x] `docker compose up -d && pnpm db:migrate && pnpm dev` starts cleanly
- [x] `curl -X POST localhost:3000/watches ...` creates a watch
- [x] `pnpm fetch-once <id>` saves a real snapshot
- [x] `docs/contextdev-notes.md` exists with links to the real docs
- [x] `pnpm test`, `pnpm lint`, `pnpm typecheck` pass; tests make zero real
      API calls
- [x] End-of-day routine done
