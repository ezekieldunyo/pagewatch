# Progress log

Claude Code appends one section here at the end of each day (see CLAUDE.md).

## Status

| Day | Focus                                       | Status |
| --- | ------------------------------------------- | ------ |
| 1   | Project setup, database, Context.dev client | done   |
| 2   | Queue, scheduler, crawl worker, URL safety  | done   |
| 3   | Normalization and change detection          | done   |
| 4   | Alerts: webhooks, Slack, email              | done   |
| 5   | Dashboard                                   | done   |
| 6   | Measurements and write-up                   | done   |
| 7   | Polish, demo, launch                        | done   |

## Notes for later

- **Labelling guidance (from held-out set 2):** v2's two misses are pairs
  with only counters + a reordered list, or only a rotated tag line, that
  were labelled real. Write down those edge cases for the labelling question
  and get a second labeller on a sample before the next held-out set.
- **Test v2 on new sites (from the report):** held-out set 2 reuses the
  pages v2 was written from, so it only shows v2 holding up over time on
  them. A third held-out set of never-seen pages, frozen before any fetch and
  labelled blind, would test generalization to other sites.
- **Still open from the report:** a churn warm-up for new watches, and
  per-watch `excludeSelectors` passed to Context.dev (Bluesky's "suggested
  accounts" box, iFixit's widgets: the 3 day-6 false alerts v2 doesn't fix).
- **App databases after the v2 upgrade:** run `pnpm rehash-snapshots` so
  stored hashes use the v2 normalization (without it, the first comparison
  after the upgrade takes the slow path; it doesn't cause false alerts).
- **After day 7:** enable private vulnerability reporting on GitHub
  (SECURITY.md points to it) when the repo goes public. Consider moving the
  repo out of OneDrive (file locks caused occasional `EBUSY` test flakes).
- **Later (optional):** an inbound endpoint for Context.dev monitor webhooks
  (`run.completed`), as an alternative trigger to polling. Verify
  `X-Context-Signature` (HMAC-SHA256 of `t.body`, 300s tolerance) on raw
  bytes. Needs a public HTTPS URL. Details in `docs/contextdev-notes.md`.
  `src/alerts/signing.ts` has the same shape and can be reused.
- **Day 7 (polish):** webhook secret rotation (the signature header already
  allows several signatures), `SECRETS_ENCRYPTION_KEY` rotation (sealed values
  are `enc:v1:` with no key id, so a second key needs a format bump and a
  re-encrypt script), and keyset pagination for `GET /api/deliveries` (it
  only has `limit` today).
- **Later (fetch history):** the dashboard's fetch history lists snapshots,
  so it only shows successful fetches. Failed attempts leave only
  `watches.last_error`. An additive `fetch_attempts` table (time, latency,
  outcome, credits) would make it complete.
- **Day 7 (bundle):** the JS bundle is 418 kB (127 kB gzip), mostly React and
  zod; route-level code splitting would cut the first load if it matters.
- **Day 7 (deploy docs):** behind a reverse proxy, set Fastify's `trustProxy`
  or the login rate limit sees every client as the proxy's IP. Sessions have
  an absolute 7-day lifetime and no idle timeout.
- **Any day (dev setup):** the repo is still inside OneDrive (day 5 ran in
  `OneDrive\Desktop\Pagewatch`; no copy outside it was found). OneDrive locks
  `node_modules` files while syncing (`EBUSY` in lint, once on day 3). Moving
  the folder out of OneDrive (git history moves with it) avoids it.
- **Day 7 (outreach), positioning:** present Pagewatch as built on top of
  Context.dev, not as a competitor to their monitors (REPORT.md section 7
  already does). Lead with noise filtering and alert reliability, and with
  the honest held-out numbers. Mention "Context.dev monitors as the trigger"
  as a planned integration.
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

## Before day 5 (2026-12-05): hardening asked for by the user

- **Destination credentials encrypted at rest** (`45eecbf`). Webhook signing
  secrets and Slack incoming-webhook URLs are sealed with AES-256-GCM
  (`src/security/secret-box.ts`), key from the new `SECRETS_ENCRYPTION_KEY`
  (32 bytes, base64; generation command in `.env.example`). Stored format is
  `enc:v1:` + base64url(iv | tag | ciphertext). Each value is sealed with
  `destination:<id>:secret` or `…:slack-url` as GCM additional data, so a
  ciphertext copied to another row or column fails to open.
  - Existing rows: `pnpm db:migrate` now also runs an idempotent data
    migration that encrypts any plaintext row. I checked it on the dev
    database with two throwaway plaintext rows (encrypted, nothing leaked,
    second run did nothing), then deleted them. The dev database had no real
    destinations.
  - The server and worker refuse to start while plaintext rows remain.
  - A worker with the wrong key retries deliveries instead of failing them
    for good: a wrong key is a deploy mistake that can be fixed.
  - Slack URLs are no longer partly shown in lists: the API returns the fixed
    `https://hooks.slack.com/services/…`, so listing doesn't decrypt.
- **No private destinations in production** (`8b30d1b`). Config validation
  fails when `DEV_ALLOW_PRIVATE_DESTINATIONS=true` and `NODE_ENV=production`,
  so both processes exit at startup. `test/startup.test.ts` starts the real
  entry points as child processes to prove it.
- **Wording** (`c9f97a3`): README and `docs/webhooks.md` now say delivery is
  "at-least-once with idempotency keys" (`Pagewatch-Delivery-Id`). The day-4
  entry above says "exactly once" in places; read those as "processed once by
  a deduplicating receiver", which is what was tested.

## Day 5 (2026-12-05): dashboard, auth

### Built

- **Auth** (`3fea125`):
  - All API routes moved under `/api` and need a session. Only `GET /health`
    and `POST /api/auth/login` are public. The guard is an `onRequest` hook
    on the encapsulated `/api` Fastify context, so it applies however the URL
    is spelled. `test/auth.test.ts` collects every registered route and
    checks each answers 401 without a session.
  - Single admin, `ADMIN_PASSWORD` (12+ characters, constant-time compare).
    The server refuses to start in production without it. In development an
    empty value means a random password per start, printed in the log.
  - Sessions in Redis, keyed by the SHA-256 of a random 256-bit token (a
    Redis dump has no usable tokens), 7-day lifetime, deleted on logout.
    Cookie `pw_session`: HttpOnly, SameSite=Lax, Path=/; in production
    `__Host-pw_session` and Secure.
  - CSRF: writes must echo the session's token in `x-csrf-token`. Checked
    in the real browser too: no cookie gives 401, a write without the token
    gives 403.
  - `@fastify/rate-limit` (Redis store): login 5/min per IP, test sends and
    "check now" 10/min. `@fastify/helmet`: strict CSP (`default-src 'self'`,
    no `unsafe-inline`, `object-src 'none'`, `frame-ancestors 'none'`), HSTS
    only in production.
- **Shared types** (`src/shared/api.ts`): zod schemas for every response.
  Server DTO functions are typed against them; the dashboard parses every
  response with them.
- **New API:** `POST /api/watches/:id/check` queues a crawl (same job ID as
  the scheduler's slot, so double clicks queue one crawl) and refuses with
  409 when today's credit budget is spent. `GET /api/watches` now includes
  `changesLast7Days`.
- **Dashboard** (`97298b3`, `web/`): Vite 8, React 19, TanStack Query, React
  Router, Tailwind 4.
  - Watches list: status dot (ok / warning / error / not checked), last
    checked, changes in the last 7 days, interval, add form. SSRF refusals
    read e.g. "Private network addresses aren't allowed."
  - Watch detail: change timeline, fetch history (latency, credits),
    ignore-pattern editor, pause/delete, "Check now" with the credit cost and
    the remaining budget. It polls until the new snapshot appears, then
    shows the credits that fetch actually used.
  - Change detail: side-by-side diff, red/green blocks, amber modified
    blocks with word-level highlights, and a "Show suppressed noise" toggle
    that greys in the churn-suppressed blocks.
  - Alerts: destinations (add, delete, send test; the webhook secret is shown
    once), recent deliveries with status, attempts, error and a retry button.
  - Header: today's remaining credits (from `/health`), also on phones.
  - Loading, empty and error states on every list.
  - Production: Fastify serves `web/dist` (hashed assets cached for a year,
    SPA fallback only for `Accept: text/html`), one process, one port.
    Development: `pnpm dev:web` proxies `/api` and `/health` to :3000.
- **XSS:** crawled text is only rendered as React text. ESLint bans
  `dangerouslySetInnerHTML`, `innerHTML`/`outerHTML` assignment and
  `insertAdjacentHTML` in `web/`. `web/src/components/DiffView.test.tsx`
  (jsdom) renders a fixture with `<script>`, `<img onerror>`, `<svg onload>`,
  an `<iframe>` and a `javascript:` link (in block text, section names and
  suppressed noise) and checks no element is created, nothing runs, and the
  text shows literally.
- **`pnpm seed:demo`** (`d31db0e`): 4 watches, 13 snapshots over a week, 5
  real changes, 3 sealed destinations, 5 delivered and 1 failed delivery. Page
  versions go through the real `crawlWatch` with a scripted fetcher, so
  normalization, noise rules and change detection are real; only timestamps
  are backdated. The pricing page's rotating "deal of the day" has seeded
  churn history, so it shows up as suppressed noise; one version changes
  only the date and cookie banner, so it produces no change at all. A forum
  page has a comment containing `<img onerror>` and `<script>`. Demo pages
  live on the reserved `acme.example` domain, and re-running replaces only
  demo rows (tested).
- **Tests:** 384 (was 348), all passing.

### Verification

- Built (`pnpm build`) and started `node dist/server.js`: dashboard at `/`,
  deep links like `/changes/<id>` get `index.html`, hashed assets are
  immutable, `/api/watches` gives 401 without a session, login sets an
  HttpOnly cookie, `/health` reports credits. All on one port.
- Drove the built dashboard in a browser at 1280 px and at phone width
  (375 px): login, watches list, watch detail, the pricing diff with the noise
  toggle, the forum change (the `<img onerror>`/`<script>` comment shows as
  text; no `img` or `script` element in the page), the alerts page, and the
  SSRF message for `http://169.254.169.254/…`.
- For the browser run I started a second server instance with the test
  password from `test/env.ts`, because reading `.env` was (rightly) blocked
  in my tooling.
- No Context.dev credits used today.

### Decisions

- **`/api` prefix:** alert emails and Slack messages link to
  `<PUBLIC_URL>/changes/<id>`. With the API at the root, that path was the
  JSON endpoint. Now it's the dashboard's diff page, and the API can't
  collide with client routes.
- **Server-side sessions over signed cookies:** logout really ends a
  session, and nothing secret is needed besides the password.
- **CSRF token header, not just "any custom header":** the token is per
  session, so a forged write needs both the cookie and a value only our page
  can read.
- **Generated dev password** instead of requiring `ADMIN_PASSWORD`
  everywhere: a fresh checkout is never an open API, and nobody has to edit
  `.env` before seeing the login page. Production still requires it.
- **Seeded churn history** for the demo instead of four extra "deal changed"
  alerts: the demo shows suppression working without a noisy timeline.
- **Fetch history = snapshots.** We don't store failed attempts, so the
  table says "Fetched" (not an HTTP status we don't have) and failures show
  as the watch's last error (see Notes for later).
- **New dependencies (approved today):** `@fastify/helmet`,
  `@fastify/rate-limit`, `@fastify/cookie`, `@fastify/static`; dev:
  `vite`, `@vitejs/plugin-react`, `react`, `react-dom`, `@tanstack/react-query`,
  `react-router`, `tailwindcss`, `@tailwindcss/vite`, `@testing-library/react`,
  `@testing-library/dom`, `jsdom`, and React types.
- **Local `.env`:** I appended a generated `SECRETS_ENCRYPTION_KEY` and
  `ADMIN_PASSWORD` (it's git-ignored). Back the key up.

### Known issues

- **Commit order differs from the day file:** auth (`feat(auth)`) landed
  before the dashboard, and the scaffold and pages are one commit
  (`feat(web)`) instead of a separate `chore(web): scaffold dashboard`.
- **Seeded demo + worker:** running `pnpm worker` on a seeded database would
  try to crawl the demo URLs (about 1 credit each per interval). The seed
  script and README warn about it.
- **Not checked:** the dev server serving `src/shared` to the browser
  (`fs.allow` is set; curl couldn't test it because of the space in the
  path). The production bundle includes it, and that was tested.
- **My tooling** again collapsed `\\` in heredocs (a seed message and an
  import-cleanup script broke). Both were caught by the formatter or the
  typecheck and redone with file tools.
- Docker Desktop was stopped at the start of the session again;
  `docker desktop start` fixed it.

### Done when

- [x] `pnpm build && pnpm start` serves dashboard and API on one port
- [x] `pnpm seed:demo` produces a convincing demo state
- [x] The XSS fixture renders as inert text (jsdom test, and in a real
      browser with the seeded forum change)
- [x] Login is rate-limited, cookies are HttpOnly, and helmet headers are
      present (`test/auth.test.ts`)
- [x] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [x] End-of-day routine from CLAUDE.md done

## Day 6 (2026-12-05 to 2026-12-07): benchmark and report

### Built

- **Benchmark harness** (`pnpm bench:run collect | status | round X`):
  19 public pages in four categories, rounds A–C on all of them and D–F on
  the 10 held-out pages. Pacing of 6.5 s between requests and 10 s per host,
  a 100-credit cap, and resume after a restart. Results (measurements and
  hashes only) in `bench/results/2026-12-05.json`; snapshot text in the
  git-ignored `bench/snapshots/`.
- **Pre-flight checks** with no credits: `pnpm bench:robots` (RFC 9309
  evaluator), terms of use read per site, key phrases confirmed in a real
  browser. Six pages were swapped or dropped (REPORT.md section 2).
- **Blind labelling** (`pnpm bench:label`): the user labelled every pair
  whose bytes changed (20 of 68), seeing only the diff. Labels are tied to
  snapshot hashes and were committed (`f0914bc`) before the detector ran.
  Ctrl+C and Ctrl+D now quit cleanly (`88fb4c5`; on Node 24 Ctrl+D used to
  leave the question pending forever).
- **`pnpm bench:detect`**: replays the snapshots through the real pipeline
  into the separate `pagewatch_bench` database and records, per pair,
  normalization only versus Pagewatch (normalization + churn). It refuses to
  run until every round is in and every pair is labelled.
- **`pnpm analyze`**: every table and both SVG charts in REPORT.md from
  committed files, with no API calls and no database. Generated blocks sit
  between `analyze` markers, are formatted with the repo's Prettier config,
  and `test/report.test.ts` fails if the report is out of date.
- **docs/REPORT.md**: TL;DR, setup and credit plan, results, the unsure
  pairs on their own, the kinds of noise found, the two extraction edge
  cases, security design, how Pagewatch relates to Context.dev monitors, and
  next steps.

### Results (the numbers are in REPORT.md)

- Fetching: 87/87 fetches succeeded, key phrase found in all 87, 87
  credits (balance 998 → 909).
- Held-out change detection (main result, 50 pairs): recall 6/6, precision
  6/13 (46.2%), 7 false alerts out of 43 noise pairs; 1 unsure pair not
  scored. Normalization alone: 6/14. Churn suppression removed one false
  alert.
- The false alerts were live counters, compact relative times ("2d"), a
  rotating tag line and reordered lists: kinds the rules weren't built for.

### Decisions

- **The held-out set is the headline**, the other 9 pages and the
  development corpus are context. No rule was changed after seeing the
  results.
- **Labels stand as given.** The Python docs C→D pair is labelled "real
  change" although the page very likely didn't change (edge case 5.1). The
  report keeps the label and states what precision would be if it were
  noise (5 of 13) instead of relabelling after the detector ran.
- **Byte-identical pairs count as noise** in the main table; a second table
  scores only the pairs whose bytes changed, which is the harder view.
- **Charts are static SVG** with light and dark colours from the dataviz
  reference palette, validated for colour-blind separation in both modes;
  every value is also in a table.
- **Credits in the report are counted like the cap counted them**
  (`creditsSpent`: what the API reported, 1 if it didn't say).

### Known issues

- Small sample: 87 fetches and 68 pairs. p95 latency is close to the maximum
  for each category, and the held-out set has only 6 real changes on 3 pages.
- The collector stopped at every reboot or logoff of this PC and was
  restarted by hand; round C started 2 minutes late. No data was lost.
- Dark mode of the charts was checked with the palette validator, not
  visually: the browser pane renders local files in light mode only.
- `pnpm bench:detect` can't be re-run from a fresh clone: it needs the local
  snapshot text, which is not committed. `pnpm analyze` works from the clone.

### Done when

- [x] Credit plan approved by the user and recorded in the report
- [x] Raw results committed in `bench/results/`
- [x] `docs/REPORT.md` complete, with tables and two charts
- [x] Every number in the report can be regenerated with `pnpm analyze`
- [x] End-of-day routine from CLAUDE.md done

## After day 6 (2026-12-07): noise rules v2 and a second held-out set

The v1 held-out result (precision 46.2%) showed the noise rules don't
generalize. Fixed before day 7, at the user's request.

### Built

- **Rules v2** in `src/diff/normalize.ts`, one step per cause in REPORT.md
  section 4: `maskCounters`, `maskCompactTimes`, `collapseLinkList` and
  `sortListRuns`. Rules are versioned (`RULES_VERSIONS`); the app uses
  v2, and v1 is kept so the benchmark can replay both.
- **15 corpus cases** (`test/corpus/33` to `47`): 7 noise cases and 8 guard
  cases that must still alert (a sale price, stock level, version bump, new
  headline in a link list, changed ranking, reordered list with an added
  item, a cable length, tag links turned into content). 36 unit tests.
- **Bench plans:** `pnpm bench:run start <day6|heldout2>`. `heldout2` is the
  10 held-out pages, 4 rounds 6 h apart, 40 fetches, cap 45.
- **`pnpm bench:detect [--run <id>]`** replays a run once per rules version
  and writes `<run>-detect-v1.json` and `-v2.json`. The v1 replay of day 6
  reproduced all 68 earlier verdicts.
- **`pnpm analyze` and REPORT.md** show v1 and v2 side by side (3.4), with
  held-out set 2 marked pending until it's labelled and detected.

### Results so far

- Corpus: v1 22/29 precision on the 47 cases, v2 22/22; recall 100% for both.
- Dev set 2 (the old held-out set 1): v2 has 0 false alerts instead of 7, no
  missed real change. Not evidence: the rules were written from these pairs.
- Other day-6 pages: 3 false alerts under both versions (Bluesky twice,
  iFixit once).

### Decisions

- **Held-out set 1 is now dev set 2**, said so in the report. Its v1 score
  stays the first held-out result; it no longer judges anything new.
- **Guards before rules.** Each v2 step lists what it must not hide, and those
  cases are in the corpus. An existing test caught one during this work:
  `maskCounters` hid "Requires version 2 or later". Fixed by never treating
  "version" as a counted noun when the number follows it, and requiring a
  colon or a plural noun in that form. This came from a unit test, not from a
  held-out pair; the day-6 verdicts were identical before and after.
- **Numbered lists keep their order**, unordered lists are compared as sets:
  a ranking changing is a real change, a tag list reshuffled is not.
- **The same pages again for held-out set 2.** It tests whether v2 holds on
  new snapshots of the pages that broke v1, not on new kinds of page. Said so
  in the report.

### Known issues

- Held-out set 2 is small: 30 pairs, and how many have real changes depends
  on what the pages do in 18 hours.
- The detect-file rename landed in the `feat(diff)` commit instead of the
  `chore(bench)` one (it was staged early). No effect on content.

## Held-out set 2 results (2026-12-08)

- Collected 2026-12-07 04:52 to 22:53 UTC: 40 fetches, 0 failed, 40 credits
  (cap 45; balance 909 to 869). Round B started 4 minutes late after the
  collector stopped with a crashed session; the user restarted it by hand.
- Labelled blind by the user, committed (`319068a`) before
  `pnpm bench:detect --run 2026-12-07` ran.
- **Rules v2:** precision 8/8, recall 8/10, 0 false alerts out of 19 noise
  pairs. **Rules v1 on the same pairs:** precision 10/11, recall 10/10.
- Both v2 misses (crates.io serde A→B, simonwillison.net B→C) contain only
  counters with reordered lists, or only the rotated tag line, and were
  labelled real. Labels kept as given; the report gives the numbers both
  ways. Only 1 changed pair was labelled noise, so v2's precision rests on
  very little.
- **Mastodon C→D** (the plushie post "disappearing"): an extraction flicker,
  not a deleted post. Round C came back as a fully rendered timeline (394
  lines), A, B and D as one raw-HTML line per post (107 lines); the plushie
  post is in both C and D. Recorded as REPORT.md edge case 5.3.

## Day 7 (2026-12-05 to 2026-12-08): polish, demo, launch

### Built

Started early on 2026-12-05 (tasks 1 and 3), finished 2026-12-08:

- CI workflow, LICENSE (MIT), CONTRIBUTING.md and SECURITY.md (`58ac0d6`).
  The repo is on GitHub (private) and CI passes; the actions are on their
  Node 24 releases and the README has the CI badge (`0b329c7`).
  Still open: enable private vulnerability reporting (SECURITY.md points
  to it).
- Fresh-clone test, following the README as written. It used its own
  compose project and ports so it wouldn't touch the dev data. Result: a
  working dashboard with demo data about 5 minutes after cloning.
  - Most of that time was `pnpm install` (2 min 22 s). Its first attempt
    failed on a Windows file lock (os error 32, probably antivirus), and a
    retry worked.
  - Migrate, seed and build together took 19 s.
- **`pnpm demo`** (`5ed93ec`) does the whole setup in one command:
  - creates `.env` from `.env.example` and fills in
    `SECRETS_ENCRYPTION_KEY` and `ADMIN_PASSWORD` (never overwriting
    existing values);
  - runs `docker compose up`, migrate, seed:demo and build, then starts the
    server;
  - needs no API key and refuses `NODE_ENV=production`.
- Second fresh-clone test, 2026-12-05: `pnpm install` then `pnpm demo`
  gave a healthy server in **224 s**. 180 s of that was `pnpm install`.
  Login worked with the generated password, and the 4 demo watches were all
  paused and flagged. A second `pnpm demo` left `.env` byte-identical and
  came up again.
- Full test run, 2026-12-05: 417 of 417 passed, plus 4 new tests for
  `pnpm demo`.
- Findings from the first fresh-clone test (1 and 2 are now solved by
  `pnpm demo`; the README still needs its rewrite):
  1. The README says to set `CONTEXTDEV_API_KEY` even for the demo. The
     demo needs no key: the placeholder value passes validation.
  2. `SECRETS_ENCRYPTION_KEY` has to be generated by hand. `pnpm demo`
     should create `.env` with a generated key if it's missing.
  3. Bug, fixed in `d4bf809`: opening `/login` while signed in showed
     "Page not found". It now redirects to the watch list.
- Full test run: 417 tests, 416 passed. The one failure was `EBUSY` from
  OneDrive locking a `node_modules` file; the file passed when re-run.
  That's one more reason to move the repo out of OneDrive.
- **README rewrite** in the day-7 order: pitch and a GIF placeholder, why,
  quickstart (demo mode, then real mode), features, a Mermaid architecture
  diagram, security, benchmark highlights, a configuration table for every
  variable in `.env.example`, license and contributing. The detailed API,
  detection, alert and script docs moved to `docs/usage.md`.
- **`docs/demo-script.md`**: a 60-second, one-take script with off-camera
  prep. Every step was walked through first on a local instance: the SSRF
  rejection message, the Acme pricing change with 2 suppressed "Today's deal"
  blocks, and a test webhook that the local receiver verified (HTTP 204,
  `OK: test`). The temporary destination was deleted afterwards.
- **`docs/outreach.md`**: a post (119 words), a founder DM (99 words) and an
  application note, with `[brackets]` for the user's details.
- **Hygiene:** no TODO/FIXME; `console.log` only in CLI entry points; no
  dead code (the only unused exports are type aliases next to their schemas,
  and test doubles). History scan: the only Context.dev key strings ever
  committed are `ctxt_secret_replace_me` and `ctxt_secret_test_dummy`; no
  other key patterns. `.env` has never been tracked. No key needs rotating.

### Decisions

- **The README stays short; details live in `docs/usage.md`.** The day-7 goal
  is a stranger understanding the repo in 60 seconds.
- **The demo creates the webhook destination off camera**, because its
  signing secret has to be pasted into the receiver before the take.
- **Benchmark claims in the README and drafts carry their caveats** (small
  sample, same pages, 2 of 10 real changes missed by v2).

### Known issues

- CI for the latest pushes couldn't be checked from here: the browser pane is
  signed out of GitHub and the repo is private. Runs #1 and #2 passed.
- The dashboard header shows credits _remaining_ as "30/30"; on narrow
  windows the "Credits today" label is hidden, so it can read as "all used".

### Done when

- [x] A fresh clone + `pnpm demo` works in under 5 minutes (224 s)
- [ ] CI is green, with the badge in the README (badge yes; latest run to be
      confirmed by the user)
- [x] `docs/demo-script.md` and `docs/outreach.md` exist
- [x] No secrets in the repo or its history
- [x] `PROGRESS.md` status table shows all days done
- [x] Final summary to the user, with their checklist

## Security hardening (after day 7)

An attacker's-eye review of the code found three issues worth fixing; each
has its own commit and tests.

### Built

- **docker-compose binds every port to 127.0.0.1, and Redis needs a
  password.** Before, Redis (no password), Postgres and Mailpit's UI listened
  on all interfaces. Anyone who could reach Redis could write a session key
  and become admin. `REDIS_URL` now carries the password
  (`redis://:pagewatch@localhost:6379`) and `REDIS_PASSWORD` sets it.
  `pnpm demo` upgrades the old default `REDIS_URL` in an existing `.env`.
- **`TRUST_PROXY`** lists the reverse proxies that may set X-Forwarded-For.
  Without it, behind nginx/Caddy every visitor shared the proxy's IP, and one
  attacker could keep the admin locked out of login (5 tries/min).
- **Sessions are bound to the admin password.** Each session stores a scrypt
  fingerprint of the password; after `ADMIN_PASSWORD` changes, old sessions
  are refused and deleted, so a stolen cookie stops working.

### Decisions

- **`TRUST_PROXY` takes addresses only**, not `true` or hop counts. `true`
  lets any direct client pick its IP. Fastify 5.12 ignores hop counts on
  purpose (fails closed), so accepting `1` would silently do nothing. Bare
  numbers are also refused as addresses, because ipaddr.js reads `1` as
  0.0.0.1.
- **The fingerprint uses scrypt, not SHA-256**, because it sits in Redis: a
  leaked dump shouldn't make the password cheap to guess offline.
- **CI's Redis has no password** (GitHub service containers can't take a
  command); CI sets `TEST_REDIS_URL` without one.

### Known issues

- Existing sessions end once after this change (they have no fingerprint).
- An existing `.env` with `REDIS_URL=redis://localhost:6379` must gain the
  password (`pnpm demo` does it; otherwise edit it by hand).

### Follow-ups (done)

- URLs in Slack and email summaries are defanged (`hxxps://evil[.]example`);
  webhooks keep raw text.
- `GET /health` includes credits only for a logged-in admin.
- Pages over 2 MiB of Markdown fail the check (not retried, credits still
  counted) instead of being stored.
- Mailpit is pinned to v1.34.1 by digest; `test/compose.test.ts` guards image
  pins, localhost-only ports and the Redis password.
- esbuild from drizzle-kit is overridden to 0.25 (Dependabot alert).
- `SECURITY.md` has a Self-audit section listing the findings and fix commits.
