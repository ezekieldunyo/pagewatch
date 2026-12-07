# Pagewatch (build plan)

[![CI](https://github.com/ezekieldunyo/pagewatch/actions/workflows/ci.yml/badge.svg)](https://github.com/ezekieldunyo/pagewatch/actions/workflows/ci.yml)

A 7-day plan for building Pagewatch, a self-hostable site-change monitor on
the Context.dev API, with Claude Code.

## How to use this folder

1. Put this folder where you keep your code and open a terminal in it.
2. Start Claude Code: `claude`
3. Each day, type:

   > Read CLAUDE.md, PROGRESS.md and days/day-1.md, then do day 1.

   (Change the number each day.)

4. At the end of each day Claude Code updates `PROGRESS.md` and commits, so
   the next session knows where things stand.

## What's here

| File            | Purpose                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------- |
| `CLAUDE.md`     | Rules Claude Code follows every session: stack, layout, security and credit-budget rules |
| `PROGRESS.md`   | Running log, updated at the end of each day                                              |
| `days/day-1.md` | Setup, database, Context.dev client                                                      |
| `days/day-2.md` | Queue, scheduler, worker, SSRF-safe URL handling                                         |
| `days/day-3.md` | Noise filtering and change detection                                                     |
| `days/day-4.md` | Signed webhooks, Slack, email (outbox pattern)                                           |
| `days/day-5.md` | Dashboard, auth, XSS-safe diff view                                                      |
| `days/day-6.md` | Benchmark + `docs/REPORT.md` write-up                                                    |
| `days/day-7.md` | Polish, CI, demo script, outreach drafts                                                 |

## Before day 1

- Install Node 22+, pnpm, Docker, and Claude Code.
- Sign up at context.dev (free tier) and get an API key. Watch the credit
  count, because the plan is built to stay within it.
- Run `git init` in this folder.

## Your parts (Claude Code won't do these)

- Approve the site list and credit plan on day 6.
- Record the demo video and post it yourself on day 7.
- Send the founder DM and the job application yourself.

This README gets replaced by the real project README on day 7.

## Running the code (so far)

Needs Node 22+, pnpm (`corepack enable pnpm`) and Docker.

**Demo in one command** (no Context.dev key needed, no credits used):

```sh
pnpm install
pnpm demo    # creates .env, starts Docker services, migrates, seeds demo data, builds, starts
```

Then open http://localhost:3000 and sign in with the `ADMIN_PASSWORD` that
`pnpm demo` generated in `.env` (it also prints it). The demo watches point at
fictional pages and are never crawled.

**Step by step**, or to watch real pages with your Context.dev key:

```sh
cp .env.example .env          # set SECRETS_ENCRYPTION_KEY and ADMIN_PASSWORD; CONTEXTDEV_API_KEY for real pages
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"  # a key
pnpm install
docker compose up -d --wait   # Postgres 16, Redis 7, Mailpit
pnpm db:migrate
pnpm seed:demo                # optional: demo watches and changes, no credits used
pnpm build && pnpm start      # dashboard + API on http://localhost:3000
```

For development, run `pnpm dev` (API on :3000, restarts on change) and
`pnpm dev:web` (dashboard with hot reload on http://localhost:5173, proxying
`/api` to :3000). `pnpm worker` (a second process) runs the scheduler and the
crawl and alert workers.

The worker checks every minute for due watches and fetches them through
Context.dev, so **it spends real credits** (about 1 per fetch). It stays
within the free plan by default: 2 requests at once, 10 per minute, 1 at a
time per site, and at most `DAILY_CREDIT_BUDGET` (default 30) credits per UTC
day. The dashboard header and `GET /health` show today's credit use. Watches
created by `pnpm seed:demo` are paused and flagged as demo data: the
scheduler, the worker and "check now" all refuse them, so they never cost
credits.

### Dashboard and API access

Sign in to the dashboard with `ADMIN_PASSWORD`. Every API route is under
`/api` and needs a session; only `GET /health` and `POST /api/auth/login` are
public. The session cookie is `HttpOnly` and `SameSite=Lax` (`Secure`, with a
`__Host-` prefix, when `NODE_ENV=production`). Requests that change something
must also send the session's CSRF token in `x-csrf-token`. Login is limited to
5 attempts per minute per IP. In production the server refuses to start
without `ADMIN_PASSWORD`; in development, if it's empty, a random one is
generated and printed at startup.

```sh
# Log in once; keep the cookie and the CSRF token.
CSRF=$(curl -s -c cookies.txt localhost:3000/api/auth/login \
  -H 'content-type: application/json' -d '{"password":"<ADMIN_PASSWORD>"}' | jq -r .csrfToken)
api() { curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' "$@"; }

curl localhost:3000/health
api localhost:3000/api/watches -d '{"url":"https://example.com","label":"Example","intervalMinutes":60}'
# rejected by the SSRF guard (400 unsafe_url):
api localhost:3000/api/watches -d '{"url":"http://169.254.169.254/latest/meta-data"}'
api localhost:3000/api/watches
api -X POST localhost:3000/api/watches/<id>/check   # queue a crawl now (about 1 credit)
pnpm fetch-once <watchId>     # one real Context.dev call (about 1 credit)
```

Pages from crawled sites are untrusted input. The dashboard renders all of
their content as text, never as HTML (ESLint bans `dangerouslySetInnerHTML`
in `web/`), and serves a strict Content Security Policy with no inline
scripts or styles.

### Change detection

Each new snapshot is compared with the previous one. Before comparing,
Pagewatch normalizes the Markdown so noise doesn't count as a change:
whitespace and list/emphasis style, tracking and session parameters in links
(`utm_*`, `fbclid`, `ref`, `sessionid`, ...), "3 hours ago", copyright years
and random IDs, plus cookie banners, newsletter prompts, ads and "Related
articles"-style sections. Dates and times are only ignored where they are
clearly volatile: after a label like "Last updated", "Published" or "Posted",
on copyright lines, and in the short footer after the page's last `---`. A
moved deadline or event date in the page body still counts as a change.
Boilerplate patterns only drop short, standalone blocks (up to 250
characters), so an article paragraph that happens to mention "accept all
cookies" is kept. The boilerplate list lives in
[`config/boilerplate.json`](config/boilerplate.json); add your own patterns
there. After changing it, run `pnpm rehash-snapshots`.

What's left is diffed block by block (headings, paragraphs, list items, table
rows). A block that changes on almost every crawl (4 of the last 5) is treated
as noise: it is stored with the change but left out of alerts.

```sh
api localhost:3000/api/watches/<id>/changes      # newest first, ?limit=&cursor=
api localhost:3000/api/changes/<changeId>        # full block + word diff
api localhost:3000/api/watches/<id>/snapshots    # newest first, ?limit=&cursor=
# Ignore a visitor counter on one watch:
api -X PATCH localhost:3000/api/watches/<id> \
  -d '{"ignorePatterns":["^visitors today: \\d+$"]}'
```

**Ignore patterns are untrusted regexes, so they're sandboxed.** A pattern like
`(a+)+$` can backtrack for hours on the right input (ReDoS) and would freeze
the worker for every watch. Pagewatch caps patterns at 200 characters and 20
per watch, rejects ones that don't compile or match empty text, and runs them
in a separate worker thread that is killed after 100 ms. When that happens the
check still completes without the patterns, and the watch shows a warning in
`lastError`.

### Alerts

When a meaningful change is detected, every matching destination gets an
alert: a signed **webhook**, a **Slack** incoming webhook, or an **email**.
Destinations can cover all watches or one (`watchId`).

```sh
# Webhook: the response includes the signing secret, shown only this once.
api localhost:3000/api/destinations \
  -d '{"type":"webhook","config":{"url":"https://example.com/pagewatch-hook"}}'
api localhost:3000/api/destinations \
  -d '{"type":"slack","config":{"url":"https://hooks.slack.com/services/..."}}'
api localhost:3000/api/destinations \
  -d '{"type":"email","watchId":"<watchId>","config":{"to":"you@example.com"}}'
api -X POST localhost:3000/api/destinations/<id>/test   # send a test alert now (10/min)
api 'localhost:3000/api/deliveries?status=failed'
api -X POST localhost:3000/api/deliveries/<id>/retry
```

**Delivery is at-least-once with idempotency keys.** The change and its
pending deliveries are saved in one transaction (an outbox), and each delivery
is retried for about a day. If a worker crashes after the receiver got a
request but before Pagewatch recorded the answer, the same delivery is sent
again. Every webhook therefore carries a `Pagewatch-Delivery-Id`, stable
across retries, as its idempotency key: receivers deduplicate on it. Webhook
URLs pass the same SSRF guard as watches, at creation and again on every send.
Webhook signing secrets and Slack URLs are encrypted at rest (AES-256-GCM,
key in `SECRETS_ENCRYPTION_KEY`). See [`docs/webhooks.md`](docs/webhooks.md)
for the payload and how to verify signatures.

Try it locally (no real mail or public URL needed):

- **Email:** lands in Mailpit at http://localhost:8025 (started by
  `docker compose up`).
- **Webhooks:** set `DEV_ALLOW_PRIVATE_DESTINATIONS=true` in `.env` (dev
  only), create a webhook destination for `http://localhost:4000/hook`, then
  run `WEBHOOK_SECRET=<secret> pnpm webhook-receiver`.

| Script                                 | What it does                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm start`              | API server (watch mode / built; `start` also serves the built dashboard)                |
| `pnpm dev:web`                         | dashboard dev server on :5173 with hot reload, proxying `/api` to :3000                 |
| `pnpm build`                           | compile the server to `dist/` and the dashboard to `web/dist/`                          |
| `pnpm worker`                          | scheduler + crawl worker (uses credits)                                                 |
| `pnpm demo`                            | one-command demo: `.env`, Docker, migrate, seed, build, start (no API key)              |
| `pnpm seed:demo`                       | replace the demo watches with a week of fixture history (no API calls)                  |
| `pnpm bench:setup`                     | create + migrate the separate benchmark database `pagewatch_bench`                      |
| `pnpm bench:run start <plan>`          | start a benchmark run: `day6` or `heldout2` (no API calls yet)                          |
| `pnpm bench:run collect` / `status`    | collect the latest run's rounds (uses credits) / show progress                          |
| `pnpm bench:label`                     | label snapshot pairs by hand, blind to the detector (q or Ctrl+C to stop)               |
| `pnpm bench:detect [--run <id>]`       | run change detection with rules v1 and v2 on the labelled pairs (needs local snapshots) |
| `pnpm analyze`                         | rebuild the tables and charts in `docs/REPORT.md` from committed results                |
| `pnpm test`                            | Vitest: unit + integration + dashboard (needs docker compose; no API calls)             |
| `pnpm lint` / `pnpm typecheck`         | ESLint + Prettier check / `tsc` for the server and the dashboard                        |
| `pnpm db:generate` / `pnpm db:migrate` | create / apply Drizzle migrations; apply also encrypts plaintext credentials            |
| `pnpm fetch-once <watchId>`            | fetch one watch now and save a snapshot (uses credits)                                  |
| `pnpm record-fixture <url>`            | save a real API response as a test fixture (uses credits)                               |
| `pnpm rehash-snapshots`                | recompute snapshot hashes after changing normalization rules (no API calls)             |
| `pnpm webhook-receiver`                | local receiver that verifies webhook signatures (needs `WEBHOOK_SECRET`)                |

`pnpm install` also sets up a git pre-commit hook (`.githooks/pre-commit`) that
runs `pnpm lint` and `pnpm typecheck`. Run `pnpm test` before pushing.

Integration tests use a separate `pagewatch_test` database, which is created
and migrated automatically.
