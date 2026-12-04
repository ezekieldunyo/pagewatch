# Day 3: normalization and change detection

**Goal:** when a new snapshot arrives, Pagewatch decides whether the page
*meaningfully* changed. Noise (timestamps, cookie banners, rotating ads,
session IDs, "last updated 3 minutes ago") must not count as a change. This is
the hard, interesting part of the project, so take care and test it well.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. Build a noise test corpus first
Before writing the algorithm, create `test/corpus/`, a set of snapshot pairs,
each with an expected result (`changed: true/false` and, if changed, what should
show up in the diff). Make at least 20 pairs, built from the recorded fixtures
and hand-edited variants:
- Only a timestamp / "updated X ago" / copyright year changed: **no change**
- A cookie banner or newsletter popup text appeared or disappeared: **no change**
- A rotating "related articles" or ad block changed: **no change**
- A tracking query string changed in links (`?utm_...`, `?ref=`): **no change**
- Whitespace or Markdown formatting changed (`*` vs `-` bullets): **no change**
- A price changed: **change**
- A paragraph was added or removed in the main content: **change**
- A row was added to a table (e.g. a changelog): **change**
- A heading was renamed: **change**
- A link target in the main content changed: **change**

Write a corpus runner test that reports precision and recall. It's fine if a
few fail at first. Don't tune the test to the code.
- Commit: `test: change-detection corpus`

### 2. Normalization pipeline (`src/diff/normalize.ts`)
Small, composable, individually tested steps applied to Markdown:
1. Normalize whitespace, line endings, and list markers.
2. Strip tracking parameters from links (utm_*, fbclid, gclid, ref, and similar).
3. Mask volatile tokens with placeholders: dates and times in common formats,
   relative times ("3 minutes ago"), long hex/uuid-like IDs, CSRF-looking
   tokens.
4. Remove blocks matching a boilerplate list (cookie consent, "subscribe to our
   newsletter", "accept all cookies", and similar). Keep the list in a config
   file so users can extend it.
5. Split into blocks (by heading and paragraph) to diff at block level.

The snapshot `content_hash` is now the hash of the *normalized* content. Write
a one-off migration script that recomputes hashes for existing snapshots.
- Commit: `feat(diff): normalization pipeline`

### 3. Change detection (`src/diff/detect.ts`)
- If the normalized hashes match, there is no change and you stop there (fast path).
- Otherwise, compute a block-level diff (use the `diff` package, and ask before
  adding it): added, removed, and modified blocks, with a word-level diff inside
  modified blocks.
- **Repeated-churn suppression:** for each watch, track which blocks change on
  almost every crawl, such as a block that changed in 4 of the last 5 snapshots.
  Treat those as noisy and leave them out of alerts, but still store them. Store
  this per-watch state in a new `watch_noise` table.
- Produce a short human-readable `summary` (e.g. "2 sections changed: Pricing,
  Changelog").
- Save a row in `changes` only for meaningful changes.
- Wire it into `crawlWatch` after saving the snapshot.
- Commit: `feat(diff): block-level change detection with churn suppression`

### 4. Per-watch ignore rules
- Add `ignore_patterns` (text[] of regexes) to `watches`, editable through
  `PATCH /watches/:id`. Apply them during normalization.
- Validate the regexes and guard against ReDoS: reject patterns longer than 200
  characters and run them with a time limit (or use `re2`, but ask before
  adding it). This is a security point worth mentioning in the README.
- Commit: `feat: per-watch ignore rules`

### 5. API
- `GET /watches/:id/changes` (paginated)
- `GET /changes/:id` (full diff)
- `GET /watches/:id/snapshots` (paginated, without the raw response)

## Done when
- [ ] The corpus runner prints precision and recall. Aim for 90%+ on both, and
      write the actual numbers in `PROGRESS.md`.
- [ ] A timestamp-only change creates no `changes` row, and a price change does
- [ ] A malicious regex like `(a+)+$` can't hang the worker
- [ ] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [ ] End-of-day routine from CLAUDE.md done
