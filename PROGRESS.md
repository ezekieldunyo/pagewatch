# Progress log

Claude Code appends one section here at the end of each day (see CLAUDE.md).

## Status

| Day | Focus                                       | Status      |
| --- | ------------------------------------------- | ----------- |
| 1   | Project setup, database, Context.dev client | done        |
| 2   | Queue, scheduler, crawl worker, URL safety  | done        |
| 3   | Normalization and change detection          | done        |
| 4   | Alerts: webhooks, Slack, email              | done        |
| 5   | Dashboard                                   | not started |
| 6   | Measurements and write-up                   | not started |
| 7   | Polish, demo, launch                        | not started |

## Notes for later

- **Later (optional):** an inbound endpoint for Context.dev monitor webhooks
  (`run.completed`), as an alternative trigger to polling. Verify
  `X-Context-Signature` (HMAC-SHA256 of `t.body`, 300s tolerance) on raw
  bytes. Needs a public HTTPS URL. Details in `docs/contextdev-notes.md`.
  `src/alerts/signing.ts` has the same shape and can be reused.
- **Day 5 (auth):** the destination and delivery endpoints are unauthenticated,
  like the rest of the API so far. `POST /destinations/:id/test` makes our
  server send a request on demand, so it needs auth and a rate limit (SSRF
  checks already apply). Also, a watch can have `lastStatus: 'ok'` with a
  non-null `lastError` (ignore patterns timed out). That's a warning, not an
  alert.
- **Day 5 (dashboard):** show deliveries per change (status, attempts,
  `lastError`) and a retry button for failed ones
  (`POST /deliveries/:id/retry`). Never show a webhook secret after creation. Slack
  URLs come back redacted from `GET /destinations` on purpose.
- **Day 7 (polish):** webhook secrets are stored in plaintext. They have to
  be readable to sign, so encrypting them at rest needs a key from the env
  (e.g. AES-GCM with `SECRETS_KEY`). Also consider secret rotation (the
  signature header already allows several signatures) and keyset pagination
  for `GET /deliveries` (it only has `limit` today).
- **Day 5 (dashboard):** `PATCH /watches/:id` now covers `active`, interval,
  label and `ignorePatterns`. The diff view can render `words` (jsdiff
  added/removed parts). Render as text only: diff content is untrusted page
  text (XSS).
- **Day 6 (benchmark), main result = a held-out corpus:** the `test/corpus`
  score (32 cases, 100/100) is a development set. I wrote the cases and tuned
  the rules against them, so it is not evidence the rules generalize. On day
  6, build a separate held-out corpus from real pages and real snapshots taken
  over time (several fetches per site, hours or days apart). Label each
  consecutive pair as "real change" or "noise" before running the detector on
  it, and do not tune rules against it: if a rule changes after seeing
  held-out results, that pair moves to the dev set and the held-out numbers
  are re-reported on what's left. Report held-out precision and recall as the
  headline numbers in REPORT.md, with the dev-set numbers only as context.
  Things to watch: dates in content now count as changes (only "last
  updated"/"published"/footer/copyright dates are masked), so look for
  volatile dates under labels we don't know; boilerplate rules only drop
  blocks up to 250 characters, so look for long banners that slip through.
  `sharedParams.excludeSelectors` (Context.dev side) could remove per-site
  noise at the source.
- **Any day (dev setup):** the repo is inside OneDrive. OneDrive locks
  `node_modules` files while syncing (`EBUSY` in lint, once on day 3). Moving
  the project out of OneDrive, or excluding `node_modules`, avoids it.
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

## Between day 2 and day 3 (2026-12-04)

- **Pre-commit hook** (`181843a`): `.githooks/pre-commit` runs `pnpm lint`
  and `pnpm typecheck`. The `prepare` script sets `core.hooksPath`, so no
  husky dependency. Tests aren't in the hook because they need Docker.
- **`DAILY_CREDIT_BUDGET` default lowered from 50 to 30** (`f4b3219`), at the
  user's request.

## Day 3 (2026-12-04): normalization and change detection

### Built

- **Noise corpus (`test/corpus/`, `test/corpus.test.ts`):** 27 snapshot pairs:
  16 noise, 11 real changes. They're built from the two recorded fixtures plus
  hand-made pricing, changelog and blog pages. Each pair has `case.json` with
  the expected verdict and the text the diff must contain. The runner prints
  precision and recall and requires 90%+. The corpus is protected from
  Prettier and git line-ending normalization, because some cases test CRLF and
  trailing spaces.
- **Normalization (`src/diff/normalize.ts`):** small exported steps, each
  unit-tested:
  1. whitespace, line endings, list markers and emphasis style
  2. tracking and session parameters stripped from URLs
  3. per-watch ignore patterns
  4. dates, times, relative times, copyright years, UUIDs, hex IDs and tokens
     masked with placeholders
  5. split into heading, paragraph, list-item, table-row and code blocks
  6. boilerplate blocks and whole sections dropped, using
     `config/boilerplate.json` (user-editable)

  `snapshots.content_hash` now hashes the normalized text.
  `pnpm rehash-snapshots` recomputes it; I ran it on the dev database (2
  checked, 1 updated).

- **Detection (`src/diff/detect.ts`, `src/crawl/changes.ts`):** if the hashes
  match, there's no change (fast path). Otherwise jsdiff compares the block
  arrays, and similar replaced blocks become "modified" with a word diff.
  Summaries name sections ("2 sections changed: Pricing, Changelog"). A
  `changes` row is written only when meaningful blocks remain, in the same
  transaction as the snapshot.
- **Churn suppression (`src/diff/churn.ts`, `watch_noise` table):** each
  block position keeps a 5-bit history of the last 5 comparisons, unchanged
  crawls included. A position that changed in 4 of the last 5 is noisy: it
  goes into `changes.diff.suppressed` instead of the alert. It becomes quiet
  again after enough unchanged crawls.
- **Ignore rules:** `watches.ignore_patterns` (text[]), settable on create
  and through the new `PATCH /watches/:id`, which also covers label,
  interval and `active`. Patterns are validated: at most 200 characters, at
  most 20, must compile, must not match empty text. They run in a
  `worker_threads` thread that is terminated after 100 ms. Thread start-up
  doesn't count against the limit. The thread is ref'd only while a request
  is in flight.
- **API:** `GET /watches/:id/changes`, `GET /changes/:id`,
  `GET /watches/:id/snapshots`, all keyset-paginated with an opaque cursor.
- **Tests:** 279 (was 167): normalization steps, block diff, churn, corpus,
  ReDoS, ignore rules end to end, pagination edge cases.

### Corpus numbers

| Detector                                | Precision | Recall |
| --------------------------------------- | --------- | ------ |
| Raw text comparison (task 1 baseline)   | 42.3%     | 100%   |
| Normalization + block diff (end of day) | 100%      | 100%   |

All 11 real changes show the expected text in the diff. **This is not a
held-out score.** I wrote the cases before the rules, but on the same day,
so the rules naturally cover them. The honest measurement belongs on day 6:
real consecutive snapshots, labelled blind (see Notes for later).

### Decisions

- **Block position as churn identity** (`section|kind|index`): a rotating
  paragraph keeps its key while its text changes every time. The cost is
  that inserting a block shifts the keys of later same-kind blocks in that
  section. That can briefly count as churn, but 4 of 5 is a high bar.
- **Suppressed blocks are stored, not dropped:** they're kept in
  `changes.diff.suppressed` when there's also a real change. If only noisy
  blocks changed, no `changes` row is written. The snapshot itself is always
  stored.
- **Dates are masked:** a page where only a date changed (an event moving
  from May 3 to May 10) reports no change. That's the right default for
  "last updated" lines; per-site exceptions need a future "don't mask" rule.
- **Ignore-pattern timeout:** if either snapshot's patterns time out, both are
  compared without patterns, so the comparison never mixes the two forms. The
  check still succeeds, with a warning in `lastError`.
- **Keyset pagination on millisecond-truncated time:** Postgres stores
  microseconds and JS Dates hold milliseconds. Paging on raw time could skip
  rows less than 1 ms apart, and a test covers this.
- **Similarity tokenizer** splits on letters and digits, so "$29/month" and
  "$35/month" are similar (modified, with a word diff) rather than unrelated.
  The history API test found this.
- **New dependency (approved):** `diff` (jsdiff 9). No `re2`; the
  worker-thread timeout was chosen instead.

### Known issues

- **Shell escaping in my tooling:** in this environment, the Bash tool
  collapses `\\` to `\` inside heredocs. It mangled `config/boilerplate.json`
  (caught by a parse error), `test/ignore.test.ts` (caught because the test
  failed), and a day-2 README curl example (fixed today). I now write files
  that contain backslashes with the file tools only.
- **Machine sleep froze a test run once:** one test reported 855 s. A clean
  rerun took about 15 s.
- **Docker Desktop stopped again** before day 3. `docker desktop start` and
  `docker compose up -d --wait` brought it back.
- **One pre-commit attempt** failed on an OneDrive `EBUSY` lock and on a real
  lint error (literal no-break-space characters in a regex). Both were fixed
  before the commit landed.

### Done when

- [x] The corpus runner prints precision and recall: 100% / 100% (baseline
      42.3% / 100%). These numbers are in this file.
- [x] A timestamp-only change creates no `changes` row, and a price change does
      (`test/changes.test.ts`)
- [x] A malicious regex like `(a+)+$` can't hang the worker
      (`src/diff/safe-regex.test.ts`, `test/ignore.test.ts`)
- [x] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [x] End-of-day routine from CLAUDE.md done

## Before day 4 (2026-12-04): two false negatives fixed

The day-3 rules missed two kinds of real change. I added corpus cases first
(`d3d2da6`), then fixed the rules (`be39ac6`).

- **Dates were masked everywhere**, so "Deadline: Dec 5" → "Dec 12" never
  alerted. Now dates and times are masked only in volatile contexts:
  - after a label like "last updated/modified", "published", "posted",
    "generated", "as of" (within 25 characters, same sentence);
  - on copyright lines;
  - in the short footer after the page's last `---`.

  Relative times ("3 hours ago"), copyright years and IDs are still masked
  everywhere. Masking now runs per block, after splitting. This replaces the
  day-3 "Dates are masked" decision above.

- **Boilerplate rules dropped any block that matched**, including a long
  article paragraph that mentions "accept all cookies". Block rules now only
  apply to blocks of 250 characters or less.
- **Corpus runner bug:** OneDrive turned the five new case folders into
  reparse points, which `Dirent.isDirectory()` reports as symlinks, so the
  runner silently read 27 of 32 cases. It now uses `statSync` and requires
  at least 32 cases.

| Detector (32 cases, 14 real changes) | Precision | Recall |
| ------------------------------------ | --------- | ------ |
| Day-3 rules                          | 100%      | 78.6%  |
| Context-aware dates, short-block BP  | 100%      | 100%   |

The three misses were `28-deadline-date-moved`, `29-event-time-moved` and
`32-long-paragraph-mentions-cookies`. Same caveat as day 3: this is the dev
set. The held-out corpus is a day-6 task (Notes for later).

## Day 4 (2026-12-04): alerts (webhooks, Slack, email)

### Built

- **Schema** (migration 0004, additive):
  - `destinations`: webhook, slack or email, optionally scoped to one watch,
    with a server-generated `whsec_` secret for webhooks.
  - `deliveries`: the outbox, unique on `(change_id, destination_id)`, plus
    `next_attempt_at` and `created_at`.
- **Outbox** (`src/alerts/outbox.ts`):
  - `detectAndStoreChange` inserts one pending delivery per matching active
    destination, in the same transaction as the `changes` row.
  - After the crawl commits, the crawl worker queues one job per delivery on
    the `deliver` queue. The job ID is `deliver-<id>`, so a repeat is a no-op.
  - Every minute, a sweeper re-queues pending deliveries more than 5 minutes
    overdue.
- **Delivery** (`src/alerts/deliver.ts`):
  - Each attempt runs in a transaction that locks the row
    (`FOR UPDATE SKIP LOCKED`), sends, and records the result.
  - Retries are scheduled from the row's `attempts`, not BullMQ's: 8 tries
    (1m, 5m, 30m, 1h, 3h, 6h, 12h, ±20% jitter, about 23 h).
  - 5xx, 408, 429, network errors and timeouts retry. Other 4xx get one
    retry. Unsafe URLs fail at once.
- **Webhooks** (`src/alerts/webhook.ts`, `signing.ts`):
  - Headers: `Pagewatch-Delivery-Id`, `Pagewatch-Timestamp`, and
    `Pagewatch-Signature: v1=` HMAC-SHA256 of `timestamp.body`.
  - Sent through `safeFetch`, so the URL is checked again at send time and
    the IP is pinned. Redirects are not followed; 10 s timeout; 64 KB cap
    on the response, which is never stored.
  - `docs/webhooks.md` covers verification, with a constant-time Node snippet,
    5-minute tolerance and a test vector.
  - `scripts/webhook-receiver.ts` verifies and deduplicates.
- **Slack** (`src/alerts/slack.ts`):
  - https on `hooks.slack.com` only, checked at create and at send.
  - Block Kit message with a "View diff" button.
  - Page text is mrkdwn-escaped, so a page can't inject `<!channel>` or
    links. A test caught that the fallback `text` field needed this too.
- **Email** (`src/alerts/email.ts`):
  - nodemailer over `SMTP_URL`, which defaults to Mailpit, now in
    docker-compose (SMTP on :1025, UI on :8025).
  - Page text is HTML-escaped and the subject is kept on one line (no
    header injection).
- **API** (`src/api/alerts.ts`):
  - `POST/GET/DELETE /destinations`. The secret is shown once; Slack URLs
    are redacted in lists.
  - `POST /destinations/:id/test`
  - `GET /deliveries?status=`
  - `POST /deliveries/:id/retry` (failed deliveries only; anything else
    gets 409).
- **Config:** `PUBLIC_URL`, `DELIVERY_CONCURRENCY`, `SMTP_URL`, `EMAIL_FROM`,
  `DEV_ALLOW_PRIVATE_DESTINATIONS`, all documented in `.env.example`.
- **Tests:** 348 (was 292): signing vector, tamper and replay; exactly-once
  (sequential and racing); simulated crash mid-send; retry through a real
  BullMQ worker; 4xx give-up; max attempts; timeouts; redirect not followed;
  SSRF at create and at send after a DNS change; Slack and email escaping;
  API.

### Decisions

- **The database row, not the queue, decides.** BullMQ jobs only say "look at
  this delivery now". Status, attempts and the next retry time live in
  Postgres. A lost Redis job, a duplicate job or a re-queued old job can't
  cause an extra send or reset the retry count, and the sweeper can always
  rebuild the queue from the table.
- **Holding a row lock during the HTTP request.** This is simple and gives
  "at most one send in flight per delivery". The cost is one Postgres
  connection per in-flight send, for at most 10 s. With
  `DELIVERY_CONCURRENCY=5` and a pool of 10 that's fine. A claim-column
  design would scale further if needed.
- **At-least-once, not exactly-once, on the wire.** If a worker dies after the
  receiver got the request, the row stays pending and the same delivery is
  sent again. That's unavoidable without the receiver's help, so every
  request carries `Pagewatch-Delivery-Id`, and the docs and receiver script
  deduplicate on it.
- **Unsafe URL at send time = permanent failure.** If DNS now points at a
  private address, retrying won't make it safe. DNS _failures_ do retry.
- **`DEV_ALLOW_PRIVATE_DESTINATIONS`** (default false; both processes log a
  warning when it's on) lifts address and port checks for destinations only,
  so the local receiver works. Watches are unaffected.
- **New dependencies (approved):** `nodemailer` and `@types/nodemailer`.
  Mailpit is a dev-only container.

### Verification (no Context.dev credits used)

I ran a scripted end-to-end check against the test database. A fake fetcher
produced a real change, which went through the outbox to the delivery worker
and on to `scripts/webhook-receiver.ts`:

- **Normal run:** the receiver got exactly one request, with a valid
  signature. The row ended `delivered`, attempt 1, HTTP 204.
- **Killed mid-delivery:** I sent SIGKILL to the worker while the receiver was
  holding the request open. The row stayed `pending` with 0 attempts. A
  restarted worker picked the job up after BullMQ's stalled-job check (about
  60 s) and re-sent it. The receiver saw the same Delivery-Id twice, acted on
  it once ("duplicate, ignored") and the row ended `delivered`. That's exactly
  one alert processed, and two requests on the wire, as designed.
- **Email:** sent through `EmailChannel` to Mailpit and read back from
  Mailpit's API (subject, recipient, body). I checked the channel directly,
  not through a full crawl → outbox → worker run. The outbox path is the same
  code the webhook check exercised.

### Known issues

- **Recovery after a hard kill is slow:** about 30–60 s, set by BullMQ's lock
  duration and stalled-check interval, which are left at their defaults.
  Fine for alerts.
- **I couldn't test Slack against real Slack** (it needs a workspace and a real
  hooks.slack.com URL). The payload and host checks are unit-tested with an
  injected transport.
- **Webhook secrets are plaintext in the database** (see Notes for later).
- **My tooling** hung once on a stray `cat` waiting for stdin. I stopped it
  and redid the step. No effect on the code.

### Done when

- [x] A detected change leads to exactly one signed webhook (scripted run with
      `scripts/webhook-receiver.ts`; also `test/deliver.test.ts`)
- [x] Emails show up in Mailpit
- [x] Killing the worker mid-delivery and restarting it still delivers
      exactly once (one processed delivery; the receiver deduplicated the
      re-send by Delivery-Id)
- [x] `docs/webhooks.md` explains verification
- [x] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [x] End-of-day routine from CLAUDE.md done
