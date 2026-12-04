# Day 7: polish, demo, launch

**Goal:** make the repo impressive to a stranger within 60 seconds, and
prepare everything the user needs to record the demo and reach out. Claude
Code prepares the materials. **The user records, posts, and sends messages
themselves.** Never post or send anything on the user's behalf.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. Fresh-clone test
- Clone the repo into a temp directory and follow the README quickstart
  **exactly as written**. Fix every step that fails or is unclear. Target: a
  working dashboard with demo data in under 5 minutes, using
  `docker compose up` + `pnpm seed:demo`, with no API key needed for the demo
  mode.
- Add a single command `pnpm demo` that does setup + seed + start.

### 2. README rewrite
Order:
1. One-line pitch + a GIF/screenshot of the diff view (leave a placeholder; the
   user records it).
2. **Why:** pages change, most changes are noise, and Pagewatch only alerts on
   meaningful ones.
3. Quickstart (demo mode, then real mode with a Context.dev key).
4. Features list.
5. An architecture diagram as a Mermaid block: API → Postgres, scheduler →
   Redis/BullMQ → worker → Context.dev, detect → outbox → deliveries.
6. Security section (short, with a link to the REPORT section).
7. Benchmark highlights with a link to `docs/REPORT.md`.
8. Configuration table (every env var).
9. License (MIT) and contributing.

### 3. Repo hygiene
- GitHub Actions CI: install, lint, typecheck, and test with Postgres + Redis
  services. Add a badge to the README.
- `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md` (how to report issues
  privately).
- Remove dead code, TODOs, and stray console.logs. Make sure `.env` is not
  committed and no secrets are in git history (`git log -p | grep -i key`).
  If a secret was ever committed, tell the user to rotate the key.

### 4. Demo script (`docs/demo-script.md`)
Write a **60-second** video script with timestamps:
- 0–5s: the problem in one sentence
- 5–20s: add a watch, with the SSRF rejection shown briefly
- 20–40s: the change detail view, toggling suppressed noise on and off
- 40–50s: the signed webhook arriving at the local receiver
- 50–60s: one number from the report + "built on Context.dev" + repo link

Include the exact commands and clicks, so recording takes one take.

### 5. Outreach drafts (`docs/outreach.md`)
Draft, for the user to edit and send themselves:
- A **LinkedIn/X post** (under 120 words): what it is, one interesting finding
  from the report, link to the repo, tag Context.dev. Lead with the finding,
  not "I built a project".
- A **DM/email to the Context.dev founder** (under 100 words): who the user is,
  a one-line description of what they built, the single most useful edge case
  from the report, links to the repo + video, and a mention of the backend
  (web crawling) or dev-rel role. No begging, no attachments.
- A short **application note** for the role, linking the repo and report.

Use `[brackets]` for anything the user must fill in (name, school, links).

## Done when
- [ ] A fresh clone + `pnpm demo` works in under 5 minutes
- [ ] CI is green, with the badge in the README
- [ ] `docs/demo-script.md` and `docs/outreach.md` exist
- [ ] No secrets in the repo or its history
- [ ] `PROGRESS.md` status table shows all days done
- [ ] Final summary to the user, with a checklist of what *they* must do now:
      record the video, add the GIF, make the repo public, post, and send the DM
