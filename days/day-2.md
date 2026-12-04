# Day 2: queue, scheduler, crawl worker, URL safety

**Goal:** watches are fetched automatically on their schedule by a background
worker, safely and reliably, and every URL a user gives us passes an SSRF guard.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. URL safety module (`src/security/url-safety.ts`)
This is the security showcase of the project, so build it carefully and test
it thoroughly.

`assertSafeUrl(input: string, opts): Promise<URL>` must:
- Accept only `http:` and `https:`. Reject `file:`, `gopher:`, `ftp:`,
  `data:`, `javascript:` and the rest.
- Reject URLs with credentials (`user:pass@host`).
- Reject `localhost`, `*.localhost`, `*.local`, `*.internal`, and
  hostnames without a dot (unless explicitly allowed in dev).
- Resolve DNS (both A and AAAA) and reject if **any** resolved address is
  private or reserved: 127.0.0.0/8, 10/8, 172.16/12, 192.168/16, 169.254/16
  (cloud metadata), 100.64/10, 0.0.0.0/8, 224/4, 240/4, ::1, fc00::/7,
  fe80::/10, ::ffff:mapped versions of all the IPv4 ranges, and IPv6 forms like
  `::ffff:127.0.0.1`. Use `ipaddr.js` (ask before adding it) rather than
  hand-written parsing.
- Handle tricky encodings: decimal (`http://2130706433`), octal (`0177.0.0.1`),
  hex (`0x7f.1`), and IPv6 literals in brackets.
- Limit ports to 80/443 by default (configurable).

`safeFetch(url, init)` for any request *our* server makes (webhooks on day 4):
- Calls `assertSafeUrl` first.
- **Pins the resolved IP** for the actual connection (a custom `lookup` on an
  undici Agent) so a DNS-rebinding attack can't switch to an internal IP
  between check and connect.
- Follows redirects **manually** (max 3), running `assertSafeUrl` on every hop.
- Enforces a timeout and a max response size.

Tests: a table-driven test file with at least 30 cases covering everything
above, including rebinding (mock DNS returning a public IP first and a private
IP second) and a redirect to `http://169.254.169.254/`.

Use `assertSafeUrl` in `POST /watches`.
- Commit: `feat(security): SSRF-safe URL validation and fetch`

### 2. Queue and worker
- BullMQ queue `crawl` in `src/queue.ts`. Job data: `{ watchId }`. Job ID
  `crawl:<watchId>:<scheduledMinute>` so the same watch can't be queued twice
  for the same slot.
- `src/worker.ts`: processes jobs by calling the shared
  `crawlWatch(watchId, fetcher)` function (move the logic out of
  `fetch-once`). Concurrency set from env `WORKER_CONCURRENCY` (default 4).
- Retries: 3 attempts with exponential backoff, but **don't retry** `AuthError`
  and treat `RateLimited` by delaying according to the API's retry-after info
  if there is any.
- After the final failure: set `last_status = 'error'` and `last_error`.
- Graceful shutdown on SIGTERM: finish current jobs, then exit.
- Commit: `feat(worker): crawl queue with retries`

### 3. Scheduler
- `src/scheduler.ts`: every minute, find active watches where
  `last_checked_at + interval <= now()` (or never checked) and enqueue them.
  Use a Postgres advisory lock (or a BullMQ repeatable job) so running two
  scheduler instances doesn't double-enqueue.
- Add a per-domain politeness limit: at most N concurrent jobs per hostname
  (env `PER_HOST_CONCURRENCY`, default 1). Explain in `PROGRESS.md` why this
  matters for crawling.
- Commit: `feat: scheduler with per-host limits`

### 4. Credit guard
- Env `DAILY_CREDIT_BUDGET` (default 50). Track credits used per day (a table
  or Redis counter). When the budget is reached, the scheduler stops enqueuing
  and logs a clear warning. Show the remaining budget in `GET /health`.
- Enforce a minimum `interval_minutes` of 15 at the API.
- Commit: `feat: daily credit budget guard`

### 5. Tests
- Integration test: create a watch, run the scheduler tick, run the worker with
  `FakeFetcher`, and assert a snapshot exists.
- Test that a duplicate enqueue in the same slot is ignored.
- Test that the budget guard stops enqueuing.

## Done when
- [ ] `pnpm dev` + `pnpm worker` together fetch due watches automatically
- [ ] `POST /watches` with `http://169.254.169.254/latest/meta-data` is rejected
- [ ] url-safety tests (30+ cases) pass, including rebinding and redirect cases
- [ ] The credit budget visibly stops crawling when reached
- [ ] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [ ] End-of-day routine from CLAUDE.md done
