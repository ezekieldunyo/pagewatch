# Pagewatch (build plan)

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

```sh
cp .env.example .env          # then put your Context.dev key in CONTEXTDEV_API_KEY
pnpm install
docker compose up -d --wait   # Postgres 16 + Redis 7
pnpm db:migrate
pnpm dev                      # API on http://localhost:3000
```

```sh
curl localhost:3000/health
curl -X POST localhost:3000/watches -H 'content-type: application/json' \
  -d '{"url":"https://example.com","label":"Example","intervalMinutes":60}'
curl localhost:3000/watches
pnpm fetch-once <watchId>     # one real Context.dev call (about 1 credit)
```

| Script                                 | What it does                                                               |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm start`              | API server (watch mode / built)                                            |
| `pnpm test`                            | Vitest: unit + integration (needs docker compose; never calls Context.dev) |
| `pnpm lint` / `pnpm typecheck`         | ESLint + Prettier check / `tsc --noEmit`                                   |
| `pnpm db:generate` / `pnpm db:migrate` | create / apply Drizzle migrations                                          |
| `pnpm fetch-once <watchId>`            | fetch one watch now and save a snapshot (uses credits)                     |
| `pnpm record-fixture <url>`            | save a real API response as a test fixture (uses credits)                  |

Integration tests use a separate `pagewatch_test` database, which is created
and migrated automatically.
