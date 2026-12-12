# Using Pagewatch

The [README](../README.md) has the quickstart. This page covers development
mode, the API, how change detection works, alerts, and every script.

## Development mode

For development, run `pnpm dev` (API on :3000, restarts on change) and
`pnpm dev:web` (dashboard with hot reload on http://localhost:5173, proxying
`/api` to :3000). `pnpm worker` (a second process) runs the scheduler and the
crawl and alert workers.

The worker checks every minute for due watches and fetches them through
Context.dev, so **it spends real credits** (about 1 per fetch). It stays
within the free plan by default: 2 requests at once, 10 per minute, 1 at a
time per site, and at most `DAILY_CREDIT_BUDGET` (default 30) credits per UTC
day. The dashboard header and `GET /health` (with a session; anonymous callers
get only the up/down checks) show today's credit use. Watches
created by `pnpm seed:demo` are paused and flagged as demo data: the
scheduler, the worker and "check now" all refuse them, so they never cost
credits.

## Ports already in use

docker-compose publishes Postgres on 5432, Redis on 6379 and Mailpit on
1025 (SMTP) and 8025 (inbox), all on 127.0.0.1 only. The server listens on
port 3000, on localhost only unless you set `HOST` (`0.0.0.0` to accept
connections from other machines; put it behind HTTPS and set `TRUST_PROXY`
if you do). If something else already uses one of these ports, set the port
variable in `.env` (Docker Compose reads it from there) and change the
matching URL to the same port:

| Port taken  | Set in `.env`                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------- |
| 5432        | `POSTGRES_PORT=15432` and `DATABASE_URL=postgres://pagewatch:pagewatch@localhost:15432/pagewatch` |
| 6379        | `REDIS_PORT=16379` and `REDIS_URL=redis://:pagewatch@localhost:16379`                             |
| 1025 / 8025 | `MAILPIT_SMTP_PORT=11025` and `SMTP_URL=smtp://localhost:11025` / `MAILPIT_UI_PORT=18025`         |
| 3000        | `PORT=3100` and `PUBLIC_URL=http://localhost:3100`                                                |

`pnpm demo` writes `.env` before it starts Docker, so if the first run stops
on a port clash, edit `.env` and run `pnpm demo` again. With a different
server port, start `pnpm dev:web` with `PAGEWATCH_API_URL=http://localhost:3100`
so its `/api` proxy finds the server. The tests read `TEST_DATABASE_URL` and
`TEST_REDIS_URL` instead (defaults: database `pagewatch_test` on
localhost:5432, Redis database 1 on localhost:6379).

## Dashboard and API access

Sign in to the dashboard with `ADMIN_PASSWORD`. Every API route is under
`/api` and needs a session; only `GET /health` and `POST /api/auth/login` are
public. The session cookie is `HttpOnly` and `SameSite=Lax` (`Secure`, with a
`__Host-` prefix, when `NODE_ENV=production`). Requests that change something
must also send the session's CSRF token in `x-csrf-token`. Login is limited to
5 attempts per minute per IP. Behind a reverse proxy, set `TRUST_PROXY` to
the proxy's address (`loopback` if it runs on the same host) so the limit
counts each client, not the proxy. Sessions, rate limits and job queues live
in Redis, which is why docker-compose's Redis requires `REDIS_PASSWORD`
(`REDIS_URL` must carry the same password). In production the server refuses to start
without `ADMIN_PASSWORD`; in development, if it's empty, a random one is
generated and printed at startup. Changing `ADMIN_PASSWORD` and restarting
ends every existing session.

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

## Change detection

A page whose Markdown is over 2 MiB is not stored: the check fails with an
error on the watch (the fetch's credit is still spent) and isn't retried.
Typical pages are tens of KB.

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
[`config/boilerplate.json`](../config/boilerplate.json); add your own patterns
there. After changing it, run `pnpm rehash-snapshots`.

Rules v2 (from the benchmark in [REPORT.md](REPORT.md)) also ignore counted
quantities ("1,204 downloads", "comments: 14"), compact relative times ("2d",
"5h" next to a post), rotating lines of tag links, and unordered list items
that only changed order. Prices, stock levels, version numbers and numbered
lists (rankings, steps) still count.

Rules v3, the default, also ignore how many people signed up ("1,204
participants", "Attendees: 88"), the size of a listing ("Showing 1-20 of 345
hackathons") and countdowns that change by themselves ("12 days left", "ends
in 3 hours"). The deadline itself is kept: "Nov 11, 2026 - Jan 11, 2027" moving
is a change. Team-size rules ("up to 4 participants") and quantities ("3 seats
left") still count. Countdown masking is a per-watch setting, on by default:
turn off **Ignore countdowns** on the watch page (or send
`{"maskCountdowns": false}`) to get an alert on every tick.

What's left is diffed block by block (headings, paragraphs, list items, table
rows). A block that changes on almost every crawl (4 of the last 5) is treated
as noise: it is stored with the change but left out of alerts. That never
hides a changed date or deadline, a countdown tick on a watch with countdown
masking off, or an added or removed item the first time it comes or goes.
What it does hide: rewording at the same position, such as a rotating "deal
of the day", and a line that keeps coming and going, such as an embed title
that some extractions leave out. Once the watch has seen that exact line both
added and removed (remembered for 30 days), its later comings and goings at a
noisy position are noise.

```sh
api localhost:3000/api/watches/<id>/changes      # newest first, ?limit=&cursor=
api localhost:3000/api/changes/<changeId>        # full block + word diff
api localhost:3000/api/watches/<id>/snapshots    # newest first, ?limit=&cursor=
# Get an alert on every countdown tick for one watch:
api -X PATCH localhost:3000/api/watches/<id> -d '{"maskCountdowns":false}'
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

## Alerts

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
key in `SECRETS_ENCRYPTION_KEY`). See [`docs/webhooks.md`](webhooks.md)
for the payload and how to verify signatures.

Try it locally (no real mail or public URL needed):

- **Email:** lands in Mailpit at http://localhost:8025 (started by
  `docker compose up`).
- **Webhooks:** set `DEV_ALLOW_PRIVATE_DESTINATIONS=true` in `.env` (dev
  only), create a webhook destination for `http://localhost:4000/hook`, then
  run `WEBHOOK_SECRET=<secret> pnpm webhook-receiver`.

## Scripts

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
