# Day 5: dashboard

**Goal:** a clean, fast dashboard someone can understand in 10 seconds. It
will star in the demo video, so it has to look good, but scope stays small.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. Setup
- `web/`: Vite + React + TypeScript. Use TanStack Query for data fetching and
  React Router. Styling: plain CSS modules or Tailwind (ask the user which).
- Dev proxy to the Fastify API. In production, Fastify serves the built files
  from `web/dist`, so there's one process and one port.
- Share zod schemas or types between server and web (a `src/shared/` folder) so
  the API and UI can't drift apart.
- Commit: `chore(web): scaffold dashboard`

### 2. Auth (simple but real)
- Single admin user. `ADMIN_PASSWORD` comes from env, and the server refuses to
  start in production without it.
- Use a session cookie: `HttpOnly`, `Secure` in production, `SameSite=Lax`.
  Rate-limit login attempts (`@fastify/rate-limit`, ask first).
- Add CSRF protection on state-changing routes: require a custom header or a
  double-submit token.
- Set security headers through `@fastify/helmet` with a strict CSP.
- Commit: `feat(auth): admin session login`

### 3. Pages
1. **Watches list:** URL, label, interval, status dot (ok/error), last
   checked ("5 min ago"), number of changes in the last 7 days, and an "Add
   watch" form with inline validation errors (including the SSRF rejection
   message, which should read clearly, e.g. "Private network addresses aren't
   allowed").
2. **Watch detail:** a timeline of changes, a fetch history (latency, status),
   ignore-pattern editor, and a "Check now" button that enqueues a crawl and
   shows the credit cost.
3. **Change detail:** a **side-by-side diff** with added (green), removed (red)
   and modified blocks, and word-level highlighting inside modified blocks.
   Include a toggle to show the suppressed noise blocks, greyed out, since that
   makes the noise filtering visible in the demo.
4. **Destinations:** list/add/delete, a "send test" button, recent deliveries
   with status, and a retry button for failed ones.
5. **Header:** remaining daily credit budget.

### 4. Quality
- Show proper loading and empty states everywhere ("No changes yet, so we'll
  alert you when something meaningful changes").
- Make it responsive enough to look fine at 1280px and on a phone.
- Never render user or page content as HTML. Everything from crawled pages is
  rendered as text. Crawled content is untrusted input, so this prevents
  stored XSS. Add a test with a fixture containing `<script>` and
  `<img onerror>` to prove it.
- Seed script `pnpm seed:demo`: creates 3–4 watches with fixture-based
  snapshots and changes, so the dashboard looks alive **without using
  credits**. This is used for the day 7 video.

## Done when
- [ ] `pnpm build && pnpm start` serves dashboard and API on one port
- [ ] `pnpm seed:demo` produces a convincing demo state
- [ ] The XSS fixture renders as inert text
- [ ] Login is rate-limited, cookies are HttpOnly, and helmet headers are present
- [ ] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [ ] End-of-day routine from CLAUDE.md done
