# Day 6: measurements and write-up

**Goal:** produce `docs/REPORT.md`, an honest, data-backed write-up of how
different kinds of sites behave through Context.dev and how well Pagewatch's
change detection works. This is the piece that shows the Context.dev team you
think like a crawling engineer, so it needs real numbers and no hype.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Credit plan (do this before any real calls)
Ask the user how many credits remain. Plan the run to use **at most half** of
what's left. Example: 4 site categories × 5 sites × 3 fetches = 60 credits.
Write the plan in `docs/REPORT.md` before running anything, and get the user's
OK.

## Tasks

### 1. Benchmark harness (`scripts/benchmark.ts`)
- Input: `bench/sites.json`, a list of `{ url, category }`. Categories:
  - **docs sites** (static, well structured)
  - **SPAs** (content rendered with client-side JS)
  - **e-commerce product pages** (prices, variants, lazy loading)
  - **news / blogs** (ads, related-article widgets, timestamps)
- Ask the user to approve the site list. Only use public pages that are fine to
  fetch: no logins, no paywalls, and respect robots.txt and the sites' terms.
  Space requests to the same host at least 10 seconds apart.
- For each fetch record: latency, success/error type, Markdown length, credits
  used, and whether the main content was present. Check the main content with a
  simple heuristic: a key phrase you pick per site appears in the output.
- Fetch each site several times over the day (e.g. 3 times, a few hours apart)
  to measure **false-positive change alerts** on pages that didn't really
  change.
- Save raw results to `bench/results/<date>.json` and commit them, so anyone
  can recompute the numbers.

### 2. Analysis (`scripts/analyze.ts`)
Output Markdown tables for:
- p50 / p95 latency and success rate per category
- Content-completeness rate per category
- Credits per fetch
- Change-detection false-positive rate with only normalization, vs. with churn
  suppression added (this shows the value of day 3's work)
- Corpus precision and recall from day 3

### 3. Write `docs/REPORT.md`
Sections:
1. **TL;DR:** 3–4 bullet points with the key numbers.
2. **Setup:** what was measured, how, on which dates, and with what limits.
   Be upfront about the small sample size.
3. **Results:** the tables plus 1–2 charts (generate SVGs into `docs/img/`
   with a small script).
4. **What made change detection hard:** concrete examples of noise and how
   each was handled.
5. **Edge cases worth sharing with Context.dev:** specific, reproducible,
   respectful observations, such as "on SPA X, the first fetch sometimes lacked
   the pricing table". Frame them as feedback, never as complaints. No security
   testing of their API (CLAUDE.md rule 3).
6. **Security design of Pagewatch:** the SSRF guard (DNS pinning, redirect
   re-checking), webhook signing and replay protection, ReDoS guarding, and
   XSS-safe rendering, each in 2–3 sentences with a link to the code.
7. **What I'd build next.**

Keep the tone factual. Every claim must be backed by a number in the results or
a link to code.

## Done when
- [ ] Credit plan approved by the user and recorded in the report
- [ ] Raw results committed in `bench/results/`
- [ ] `docs/REPORT.md` complete, with tables and at least one chart
- [ ] Every number in the report can be regenerated with `pnpm analyze`
- [ ] End-of-day routine from CLAUDE.md done
