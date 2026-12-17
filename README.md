# Pagewatch

[![CI](https://github.com/ezekieldunyo/pagewatch/actions/workflows/ci.yml/badge.svg)](https://github.com/ezekieldunyo/pagewatch/actions/workflows/ci.yml)

**A self-hosted site-change monitor built on [Context.dev](https://context.dev): it alerts you when a page changes in a way that matters, and stays quiet about the rest.**

![Pagewatch demo: a gist edit shows up as a change in the dashboard and arrives as a signed webhook](docs/img/demo.gif)

## Why

Pages change all the time, and most of those changes don't matter: a
timestamp ticks, a download counter goes up, a sidebar rotates its tags, a
cookie banner comes and goes. A monitor that alerts on every byte trains you
to ignore it. Pagewatch fetches each page as clean Markdown through
Context.dev, strips that noise, diffs what's left block by block, and only
alerts on changes a person would want to hear about. Everything it decided to
ignore is still one click away in the change view.

## Quickstart

Pagewatch is self-hosted: you run it on your own machine or server, and it
has a single admin login (one password in `.env`), not user accounts.

Needs Node 22+, pnpm (`corepack enable pnpm`) and Docker. If ports 3000,
5432, 6379, 1025 or 8025 are already taken, see
[Ports already in use](docs/usage.md#ports-already-in-use).

**Demo mode** (no Context.dev key, no credits used):

```sh
git clone https://github.com/ezekieldunyo/pagewatch.git && cd pagewatch
pnpm install
pnpm demo
```

`pnpm demo` creates `.env` with generated secrets, starts Postgres, Redis and
Mailpit in Docker, migrates, seeds a week of demo history, builds and starts
the server. Open <http://localhost:3000> and sign in with the
`ADMIN_PASSWORD` it prints. A fresh clone gets there in about 5 minutes, most
of it `pnpm install`. Demo watches point at fictional pages and are never
crawled.

**Real mode** (watches real pages, about 1 credit per fetch):

1. Run `pnpm demo` once first: it creates `.env` with the secrets and starts
   Docker. Stop it with Ctrl+C so port 3000 is free.
2. Put your key in `.env`: `CONTEXTDEV_API_KEY=ctxt_secret_...` (get one at
   <https://context.dev/dashboard/api-keys>).
3. Start the server and, in a second terminal, the worker:

   ```sh
   pnpm build && pnpm start   # dashboard + API on http://localhost:3000
   pnpm worker                # scheduler + crawl and alert workers (uses credits)
   ```

4. Add a watch in the dashboard. The worker checks every minute for due
   watches and stays within the free plan by default (10 requests a minute,
   2 at once, at most 30 credits a day; see [Configuration](#configuration)).

**Try it on a page you control.** Make a public gist, click **Raw**, and
remove the revision ID from the URL so it always points at the latest
version:

```text
https://gist.githubusercontent.com/<user>/<gist-id>/raw/<file>
```

Watch that URL in real mode, then edit the gist. On the next check Pagewatch
records the change and sends your alert. GitHub caches raw files, so an edit
can take a few minutes to show up.

More: development mode, the API, ignore patterns, alerts and every script
are in [docs/usage.md](docs/usage.md).

## Features

- **Noise-aware change detection.** Normalizes whitespace, tracking
  parameters, relative times ("3 hours ago", "2d"), copyright years, counters
  and participant counts, countdowns ("12 days left", per watch), cookie and
  newsletter banners, rotating tag lines and list order, then diffs headings,
  paragraphs, list items and table rows. Blocks that change on almost every
  check are suppressed automatically, but a changed date always alerts, and
  so does an added or removed item unless that exact line keeps coming and
  going.
- **Change view** with a word-level diff and a toggle to show the suppressed
  noise.
- **Alerts** by signed webhook, Slack or email, per watch or for all watches,
  with retries for about a day and a delivery log with manual retry.
- **Per-watch ignore patterns** (regexes, sandboxed against ReDoS).
- **Credit budget**: a daily cap, rate limits matching the Context.dev free
  plan, and today's usage in the dashboard header.
- **Self-hosted**: Postgres, Redis, one server process and one worker
  process. Single admin password, no external accounts.
- **Benchmark harness** that measures fetching and change detection on real
  pages, with blind human labels ([docs/REPORT.md](docs/REPORT.md)).

## Architecture

```mermaid
flowchart LR
  UI[Dashboard<br/>React] --> API[API<br/>Fastify]
  API --> PG[(Postgres)]
  S[Scheduler] -->|due watches| CQ[(Redis / BullMQ<br/>crawl queue)]
  CQ --> W[Crawl worker]
  W -->|scrape| CD[Context.dev API]
  W --> D[Normalize + detect]
  D -->|snapshot, change and pending<br/>deliveries in one transaction| PG
  PG -->|outbox| DQ[(Redis / BullMQ<br/>delivery queue)]
  DQ --> DW[Delivery worker]
  DW --> OUT[Webhook / Slack / email]
```

Every Context.dev call goes through one client in
[`src/contextdev/`](src/contextdev), so the rest of the code doesn't depend on
the API's response shape. The outbox makes alerts at-least-once: if Redis
loses a job, a sweeper finds the pending delivery in Postgres and queues it
again, and each webhook carries a stable `Pagewatch-Delivery-Id` so receivers
can deduplicate.

## Security

Crawled pages and the URLs entered in the dashboard or API are untrusted, so:

- **SSRF guard:** every watch and webhook URL is resolved and refused if it
  points at a private, loopback or link-local address; connections are pinned
  to the checked address and every redirect is checked again.
- **Signed webhooks** (HMAC-SHA256 over timestamp and body, 5-minute replay
  window), with signing secrets and Slack URLs encrypted at rest.
- **ReDoS guard** for hand-written ignore patterns (worker thread, 100 ms
  limit).
- **XSS-safe rendering:** page content is only ever rendered as text, behind
  a strict Content Security Policy.

Details and code links: [REPORT.md section 6](docs/REPORT.md#6-security-design-of-pagewatch).
To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Benchmark highlights

From [docs/REPORT.md](docs/REPORT.md), measured on real public pages with
labels given blind, before the detector ran:

- **Fetching:** 87 of 87 Context.dev fetches succeeded across docs,
  client-rendered SPAs, shops and news fronts (19 pages), with each page's
  main content present every time, at 1 credit per fetch.
- **Noise rules v1 didn't generalize:** on 50 held-out pairs, 46.2%
  precision (7 false alerts out of 43 noise pairs), with every real change
  caught.
- **Rules v2** fix the four causes (counters, compact times, rotating tag
  lines, list order). On new snapshots of the same pages: no false alerts out
  of 19 noise pairs and 8 of 10 real changes caught. Both misses contained
  only counter, list-order or tag-line changes and were labelled real. A small
  sample, and not yet tested on unseen sites.
- **Three extraction edge cases** worth knowing for any diff-based monitor,
  including a timeline that came back in two different formats
  ([section 5](docs/REPORT.md#5-extraction-edge-cases-worth-sharing-with-contextdev)).

Every number is rebuilt from committed data with `pnpm analyze`.

## Configuration

All settings are environment variables in `.env`; `.env.example` documents
each one. `pnpm demo` fills in the required secrets for you.

| Variable                         | Default                                                   | What it does                                                                                |
| -------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `NODE_ENV`                       | `development`                                             | `production` turns on secure cookies and refuses unsafe dev settings                        |
| `DATABASE_URL`                   | `postgres://pagewatch:pagewatch@localhost:5432/pagewatch` | Postgres connection (matches docker-compose)                                                |
| `BENCH_DATABASE_URL`             | `DATABASE_URL` with database `pagewatch_bench`            | separate database for benchmark runs                                                        |
| `REDIS_URL`                      | `redis://:pagewatch@localhost:6379`                       | Redis connection; password matches `REDIS_PASSWORD` (docker-compose)                        |
| `REDIS_PASSWORD`                 | `pagewatch`                                               | password docker-compose gives Redis; change it together with `REDIS_URL`                    |
| `CONTEXTDEV_API_KEY`             | placeholder                                               | Context.dev secret key; needed only to watch real pages                                     |
| `PORT`                           | `3000`                                                    | port of the API server and dashboard                                                        |
| `HOST`                           | `localhost`                                               | address the server listens on; `0.0.0.0` to accept connections from other machines          |
| `TRUST_PROXY`                    | empty                                                     | proxy IPs/CIDRs (e.g. `loopback`); set behind nginx/Caddy so login limits are per client    |
| `ADMIN_PASSWORD`                 | empty                                                     | dashboard password, 12+ characters; required in production (a random one is printed in dev) |
| `SECRETS_ENCRYPTION_KEY`         | **required**                                              | 32 random bytes, base64: encrypts webhook secrets and Slack URLs. Back it up                |
| `WORKER_CONCURRENCY`             | `2`                                                       | crawl jobs one worker process runs at once                                                  |
| `CONTEXTDEV_MAX_CONCURRENT`      | `2`                                                       | Context.dev requests in flight across all workers (free plan: 2)                            |
| `CONTEXTDEV_REQUESTS_PER_MINUTE` | `10`                                                      | Context.dev requests per minute across all workers (free plan: 10)                          |
| `PER_HOST_CONCURRENCY`           | `1`                                                       | crawl jobs at once against the same site                                                    |
| `DAILY_CREDIT_BUDGET`            | `30`                                                      | credits the scheduler may spend per UTC day                                                 |
| `PUBLIC_URL`                     | `http://localhost:3000`                                   | base URL used in alert links                                                                |
| `DELIVERY_CONCURRENCY`           | `5`                                                       | alert deliveries one worker process sends at once                                           |
| `DEV_ALLOW_PRIVATE_DESTINATIONS` | `false`                                                   | dev only: lets alert destinations point at localhost (turns off the SSRF guard for them)    |
| `SMTP_URL`                       | `smtp://localhost:1025`                                   | SMTP server for email alerts (default: Mailpit, inbox at http://localhost:8025)             |
| `EMAIL_FROM`                     | `Pagewatch <pagewatch@localhost>`                         | sender address for email alerts                                                             |

## License and contributing

MIT, see [LICENSE](LICENSE). Contributions are welcome: see
[CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and commit style.

This project was built in 7 days with Claude Code, following the plan in
[`days/`](days) and the rules in [CLAUDE.md](CLAUDE.md); [PROGRESS.md](PROGRESS.md)
is the day-by-day log.
