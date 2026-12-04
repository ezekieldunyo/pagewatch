# Progress log

Claude Code appends one section here at the end of each day (see CLAUDE.md).

## Status

| Day | Focus                                       | Status      |
| --- | ------------------------------------------- | ----------- |
| 1   | Project setup, database, Context.dev client | done        |
| 2   | Queue, scheduler, crawl worker, URL safety  | done        |
| 3   | Normalization and change detection          | not started |
| 4   | Alerts: webhooks, Slack, email              | not started |
| 5   | Dashboard                                   | not started |
| 6   | Measurements and write-up                   | not started |
| 7   | Polish, demo, launch                        | not started |

## Notes for later

- **Day 4 (webhooks):** send every webhook through `safeFetch()` in
  `src/security/url-safety.ts`. It pins the IP, re-checks redirects, and
  limits time and size. Add an `ALLOW_PRIVATE_URLS` dev env var (maps to
  `allowPrivate`) if you need a local test receiver. Never enable it by default.
- **Day 4+ (optional):** an inbound endpoint for Context.dev monitor webhooks
  (`run.completed`), as an alternative trigger to polling. Verify
  `X-Context-Signature` (HMAC-SHA256 of `t.body`, 300s tolerance) on raw
  bytes. Needs a public HTTPS URL. Details in `docs/contextdev-notes.md`.
- **Day 3 (noise):** even with `mainContentOnly`, the quickstart snapshot
  contains UI text like "Copy pageCopy page" and "Was this page helpful?
  YesNo". Good first normalization cases. `sharedParams.excludeSelectors`
  (up to 50 CSS selectors) could filter per site at the source.
- **Day 3 (hash):** `contentHash()` hashes raw markdown. Switch it to
  normalized content.
- **Day 6 (write-up):** Context.dev has its own `POST /monitors` API (read on
  day 2, summary and decision in `docs/contextdev-notes.md`). Worth a
  paragraph in REPORT.md on why Pagewatch polls instead: its own noise rules,
  full snapshots, no public endpoint needed, no 10-monitor cap.
- **Day 6 (report) and day 7 (outreach), positioning:** present Pagewatch as
  built on top of Context.dev, not as a competitor to their monitors. Lead
  with noise filtering (day 3) and alert reliability (day 4: signed webhooks,
  outbox, retries). Mention "Context.dev monitors as the trigger" as a planned
  integration. Keep the "why we poll" paragraph above framed as a design
  trade-off for self-hosting, not as a criticism of monitors.
- **Day 5 (API):** there's no way to pause/resume a watch (`active`) or
  change its interval yet. The scheduler already honours `active`.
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

## Day 2 (2026-12-04): URL safety, queue, worker, scheduler, credit budget

### Built

- **Context.dev monitors review (before the scheduler):** read the monitors
  and webhooks docs. Summary and decision are in `docs/contextdev-notes.md`.
  We keep polling (the user agreed). Monitors would replace our own change
  detection, their webhooks need a public HTTPS endpoint and carry diffs
  instead of full pages, and the free plan allows only 10 of them.
- **SSRF guard (`src/security/url-safety.ts`):** `assertSafeUrl` checks the
  scheme (http/https only), credentials, port (80/443 by default) and hostname
  (`localhost`, `*.localhost`, `*.local`, `*.internal`, single-label). It
  then resolves A and AAAA records and rejects if **any** address isn't public
  unicast. `safeFetch` pins the checked IPs through an undici `Agent` with a
  custom `lookup`. It follows up to 3 redirects by hand and re-checks each hop.
  It also enforces a timeout and a size limit. `POST /watches` uses it and
  answers `400 unsafe_url` with a `reason`. The table-driven tests have 90
  cases: encodings, IPv6 forms, mapped addresses, rebinding, and a redirect to
  169.254.169.254.
- **Queue + worker:** BullMQ queue `crawl`, one job per watch per minute.
  `crawlWatch()` is shared by the worker and `fetch-once`. Jobs get 3
  attempts with exponential backoff (10s, 20s). On a 429, the whole queue
  pauses for Retry-After (60s if missing) without using an attempt. On a 402
  `USAGE_EXCEEDED`, it pauses for an hour. `AuthError` isn't retried. The
  watch is marked `error` only after the final failure. SIGTERM/SIGINT stop
  the scheduler and let active jobs finish (`worker.close()`).
- **Scheduler (`src/scheduler.ts`, runs inside `pnpm worker`):** runs every
  minute inside a transaction holding a Postgres advisory lock.
- **Per-host limit:** a Redis sorted-set lease per hostname
  (`PER_HOST_CONCURRENCY`, default 1). Jobs for a busy host are delayed 5 to
  10s without using an attempt. Leases expire after 2 minutes, so a crashed
  worker can't block a host for long.
- **Credit budget:** `DAILY_CREDIT_BUDGET` (default 50) is tracked in a Redis
  counter per UTC day, from the credits each fetch actually reports (1 if not
  reported). The scheduler queues at most `remaining - pending jobs` and
  logs a warning when it holds watches back. `GET /health` reports
  `credits: {date, used, budget, remaining}`. The API minimum interval is now
  15 minutes.
- **Live check:** I ran `pnpm dev` + `pnpm worker` with
  `DAILY_CREDIT_BUDGET=1` and two due watches. The worker fetched
  example.com (1,970 ms, **1 credit**) and held example.org with the budget
  warning. Later ticks held it too. `/health` showed `used 1, remaining 0`.
  `POST /watches` with the metadata URL returned 400 `private_address`.
  Running total: 2 credits used since day 1.
- **Tests:** 166 in total (was 39). They include the scheduler → worker → snapshot
  pipeline, duplicate-slot enqueue, budget cut-off, advisory lock and host
  leases. All use `FakeFetcher` or fake DNS, so there are no real API or
  DNS calls.

### Decisions

- **Free-plan rate limits are enforced across all processes:**
  `queue.setGlobalConcurrency(CONTEXTDEV_MAX_CONCURRENT=2)` and a BullMQ
  limiter of `CONTEXTDEV_REQUESTS_PER_MINUTE=10` per 60s. Both live in Redis,
  so adding worker processes can't go over the org limits.
  `WORKER_CONCURRENCY` defaults to 2, not the day file's 4: a higher value
  would only leave jobs waiting on the global cap.
- **`last_enqueued_at` column (migration 0001, additive):** a watch is due
  when both `last_checked_at` and `last_enqueued_at` are older than the
  interval. Without it, a watch whose job is waiting or retrying would be
  queued again every minute. The minute-slot job ID is a second guard.
- **Job IDs use dashes** (`crawl-<watchId>-<minute>`): BullMQ reserves `:`
  in custom IDs.
- **Why per-host politeness matters:** many watches often point at one site
  (docs pages, a competitor's pricing and changelog). Without a cap, a
  scheduler tick would hit that site with a burst of requests. Through
  Context.dev the requests come from their infrastructure, but a burst still
  looks like a bot to the target. It can get our pages rate-limited, blocked
  or served CAPTCHAs, and that shows up as false "changes" or failures. One
  request at a time per host spreads the load, and the Redis lease makes it
  hold across workers. This is standard crawler etiquette.
- **SSRF allowlist, not blocklist:** only addresses ipaddr.js classes as
  `unicast` pass. Unknown, reserved, documentation and transition ranges
  (6to4, Teredo, NAT64) fail by default. IPv4-mapped IPv6 addresses are
  unwrapped and checked as IPv4.
- **Encodings:** the WHATWG URL parser already canonicalizes decimal, octal,
  hex and short IPv4 forms, so we check exactly the address the network stack
  will use. The tests cover each form.
- **Watched URLs are checked, though Context.dev fetches them:** the guard
  stops our database from storing internal targets. It's also the same code
  that protects webhooks (day 4), which our server fetches directly.
- **402 pauses for an hour instead of pausing the queue forever:** a paused
  BullMQ queue stays paused across restarts until someone resumes it by hand.
  A 1-hour rate-limit recovers on its own once credits come back.
- **New dependencies (approved):** `bullmq` (stack), `ipaddr.js` (IP
  ranges), `undici` (an `Agent` with a custom `lookup` for IP pinning).
  The optional native `msgpackr-extract` build is denied in
  `pnpm-workspace.yaml`; BullMQ falls back to pure JS.

### Known issues

- `f786ddb` was committed with a type error, fixed in `d112835`. The cause
  was a check piped through `tail`, which hid its exit code.
- The client retries a 5xx once inside a job. That can mean 2 API requests for
  one limiter slot, so in rare cases we could slightly exceed 10/min.
- A busy-host delay still uses one limiter slot (the limiter counts job
  starts).
- Graceful shutdown relies on BullMQ's `worker.close()`. There's no automated
  test that sends a signal. Windows doesn't deliver SIGTERM to node; Ctrl+C
  (SIGINT) takes the same path.
- The budget assumes 1 credit per queued job. If a fetch costs more, the
  overshoot is at most one tick's worth.

### Done when

- [x] `pnpm dev` + `pnpm worker` together fetch due watches automatically
- [x] `POST /watches` with `http://169.254.169.254/latest/meta-data` is rejected
- [x] url-safety tests (30+ cases) pass, including rebinding and redirect cases
- [x] The credit budget visibly stops crawling when reached
- [x] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [x] End-of-day routine from CLAUDE.md done
