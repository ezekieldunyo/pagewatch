# Pagewatch: instructions for Claude Code

Read this file in full at the start of every session. Then read `PROGRESS.md`,
then the day file you were asked to work on (`days/day-N.md`).

## What we are building

Pagewatch is an open-source, self-hostable **site-change monitor** built on the
[Context.dev](https://context.dev) web data API. A user adds a URL; Pagewatch
fetches a clean Markdown/JSON version of the page through Context.dev on a
schedule, detects _meaningful_ content changes (ignoring noise like cookie
banners, timestamps and rotating ads), and sends alerts by webhook, Slack or
email. A small dashboard shows watched pages, change history and diffs.

This is a portfolio project. Its audience is the Context.dev team (they are
hiring a backend engineer for web crawling and a technical dev-rel). So the code
must be clean, well tested, and easy for a stranger to run in under 5 minutes.

## Stack (do not change without asking the user)

- **Language:** TypeScript (strict mode), Node.js 22+
- **Package manager:** pnpm
- **API server:** Fastify
- **Queue / scheduling:** BullMQ on Redis
- **Database:** Postgres, accessed through Drizzle ORM with migrations
- **Validation:** zod (all external input, all env vars, all API responses)
- **Tests:** Vitest. Integration tests use the real Postgres and Redis from
  docker-compose.
- **Dashboard:** Vite + React + TypeScript in `web/`
- **Local infra:** `docker-compose.yml` with Postgres and Redis
- **Lint/format:** ESLint + Prettier

## Repository layout (target)

```
pagewatch/
  CLAUDE.md            this file
  PROGRESS.md          running log, updated at the end of every day
  README.md            for humans: what it is, quickstart, architecture
  days/                one instruction file per day
  docker-compose.yml
  .env.example
  src/
    config.ts          zod-validated env
    db/                drizzle schema + migrations
    contextdev/        API client + types + recorded fixtures
    crawl/             worker that fetches snapshots
    diff/              normalization + change detection
    alerts/            webhook / Slack / email delivery
    security/          url-safety (SSRF guard)
    api/               Fastify routes
    scheduler.ts
    server.ts
    worker.ts
  web/                 dashboard
  test/
  docs/
    REPORT.md          day 6 write-up
```

## Hard rules

1. **Never invent Context.dev API details.** Before writing the client, read
   their real docs (https://context.dev and its docs pages). If you can't reach
   the docs, stop and ask the user to paste the relevant endpoint docs. Keep
   every Context.dev call behind the interface in `src/contextdev/` so the rest
   of the code never depends on their exact response shape.
2. **Protect the credit budget.** The free tier has a small number of credits
   (about 500 at the time of planning). Tests must NEVER call the real API: use
   recorded fixtures and a fake client. Real calls only happen when the user
   runs the app or an explicit script like `pnpm record-fixture <url>`. Log
   how many credits each real run uses when the API tells us.
3. **Never test Context.dev's systems for vulnerabilities.** No SSRF probing,
   fuzzing, or load-testing their production API. Our security work is about
   _our own_ code (see `src/security/`).
4. **Secrets only in `.env`.** `.env` is git-ignored. Keep `.env.example` up to
   date with every variable, with a comment per variable.
5. **Every user-supplied URL goes through `src/security/url-safety.ts`** before
   it's stored or fetched. This matters most for webhook URLs, which _our_
   server fetches directly.
6. **Tests with every feature.** A day is not done until `pnpm test`,
   `pnpm lint` and `pnpm typecheck` all pass.
7. **Small commits** with conventional-commit messages (`feat:`, `fix:`,
   `test:`, `docs:`, `chore:`). Commit at the end of each numbered task in a
   day file, not one giant commit.
8. **Ask before** adding a new dependency that isn't in the stack above,
   changing the database schema in a way that drops data, or anything that
   costs money.
9. **Don't skip ahead.** Do only the current day's tasks. If you notice
   something for a later day, add it to the "Notes for later" list in
   `PROGRESS.md`.

## End-of-day routine (every day)

1. Run `pnpm test && pnpm lint && pnpm typecheck` and fix anything that fails.
2. Check every item in the day file's **Done when** list and confirm each one.
3. Append a section to `PROGRESS.md`: what was built, decisions made and why,
   known issues, notes for later.
4. Update `README.md` if setup steps or features changed.
5. Commit, then give the user a short summary and tell them which day file to
   use next.
