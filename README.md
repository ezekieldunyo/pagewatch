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
