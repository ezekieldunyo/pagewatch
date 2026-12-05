# Pagewatch on Context.dev: benchmark and change-detection report

> **Status: plan approved by the project owner on 2026-12-05; collection
> running.** The sections below this plan are written after the runs.

## Credit plan

**Budget.** The last balance the API reported was **998 credits**
(`key_metadata.credits_remaining` on the 2026-12-04 fetch). The project rule
for day 6 is to use at most half of what's left, so the ceiling is **499**.
This plan uses **at most 100** (about 10% of the balance), which leaves room
for day 7's demo and for re-runs.

**What gets fetched.** There are 19 public pages in four categories: docs,
client-rendered SPAs, e-commerce product pages, and news/blogs. The list is in
[`bench/sites.json`](../bench/sites.json). 10 of the 19 (`heldOut: true`) also feed the held-out change-detection corpus. That
set mixes pages that change for real (news fronts, changelogs, a shop page)
with pages that shouldn't change at all (Python docs, the static quotes
page), so the corpus has both positives and negatives.

| Run                         | Pages | Fetches each | Credits (1 per scrape) | When                     |
| --------------------------- | ----: | -----------: | ---------------------: | ------------------------ |
| Rounds A–C: benchmark       |    19 |            3 |                     57 | start, +4 h, +8 h        |
| Rounds D–F: held-out corpus |    10 |            3 |                     30 | +24 h, +36 h, +48 h      |
| Reserve (retries, re-runs)  |       |              |                     13 | only if needed           |
| **Hard cap**                |       |              |                **100** | the harness stops at 100 |

Each held-out page ends up with 6 snapshots (5 consecutive pairs), and each
other page with 3 (2 pairs): **68 labelled pairs** in total.

**Limits the harness enforces.**

- Plain scrapes only (1 credit): no JSON extraction or browser actions.
- One request at a time, at most 10 per minute, and at least 10 s between two
  requests to the same host.
- It stops once the credits it has spent (as the API reports them) reach the
  cap.
- Credits used and remaining are logged after every fetch.
- Results go to the separate `pagewatch_bench` database (`pnpm bench:setup`)
  and to `bench/results/<date>.json`. They never touch the app database or the
  demo data.

**Before round A (no credits).**

1. Fetch each site's `robots.txt` directly and drop any page that
   `User-agent: *` disallows.
2. Read each site's terms of use for automated-access clauses. Drop or swap
   any page that is unclear.
3. Open each page in a real browser and confirm its key phrase is there. This
   way, a missing phrase in the Context.dev output means missing content, not
   a bad phrase. Pages and phrases that fail this check get replaced, and the
   replacements are listed here before any fetch.

**Held-out labelling protocol.** Each consecutive pair is labelled "real
change" or "noise" from a plain line diff of the raw Markdown, and the labels
are committed before Pagewatch's detector runs on the pairs. No rule is tuned
against these pairs. If a rule changes after I see held-out results, the
affected pairs move to the dev corpus and the held-out numbers are reported
on the rest.

**What this sample can and can't show.** 19 pages × 3 fetches is enough to
spot behaviour per category (e.g. an SPA that comes back empty), not to give
tight latency percentiles. The report will give the n for every number.

### Pre-flight checks (2026-12-05, no credits used)

The proposed list had 20 pages. Six were swapped or dropped after the checks
below, which leaves 19 pages. Pages that the terms forbid or that robots.txt
blocks are never fetched.

| Page                 | Problem                                                                                                  | Change made                      |
| -------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------- |
| raspberrypi.com      | terms s. 5.8 forbid "web scraping in relation to our site"                                               | replaced by Adafruit's Pi 5 page |
| allbirds.com         | terms s. 4 forbid access "through any automated means"                                                   | dropped                          |
| shop.pimoroni.com    | terms forbid using the site "to spam, phish, pharm, pretext, spider, crawl, or scrape" (Shopify default) | replaced by web-scraping.dev     |
| news.ycombinator.com | YC site terms forbid "data mining, robots, scraping"                                                     | replaced by lobste.rs, see below |
| lobste.rs            | robots.txt: `User-agent: *` / `Disallow: /` (only named search engines are allowed)                      | replaced by blog.rust-lang.org   |
| theguardian.com      | terms could not be read with the tools available                                                         | replaced by lwn.net              |
| nodejs.org           | OpenJS terms are only offered as a file download, not read                                               | replaced by the Rust std docs    |

How each check was done:

- **robots.txt:** `pnpm bench:robots` fetches each site's robots.txt directly
  and evaluates it for `User-agent: *` (RFC 9309: longest match wins, Allow
  wins a tie, a 4xx means no rules, a 5xx means "assume disallowed"). Result:
  19 of 19 allowed.
- **Terms of use:** read for automated-access clauses. No clause against a
  handful of fetches was found for python.org, Mozilla (MDN), rust-lang.org,
  the Linux Foundation (kubernetes.io), GitHub, crates.io, mastodon.social,
  Bluesky, Algolia, iFixit, Adafruit, Cloudflare, LWN (FAQ only; no separate
  terms page was found) or simonwillison.net.
  - GitHub's Acceptable Use Policies allow scraping except for spam and selling
    personal data.
  - Cloudflare's terms ban automated access only for AI training.
  - crates.io asks API users for at most 1 request per second.
  - toscrape.com and web-scraping.dev are sandboxes built for scraping
    practice. They are labelled as such in the results because they are
    friendlier than real shops.
- **Key phrases:** every page was opened in a real browser, which runs
  JavaScript, and its key phrase was confirmed present. Phrases are matched
  case-insensitively, ignoring whitespace, quote style and Markdown emphasis.
  - For news front pages, the phrase checks the page shell rather than a
    specific article, because the articles rotate. This makes "content
    present" a weaker signal there.

**What is stored.** The results file holds measurements and hashes only:
latency, size, error type, credits, whether the key phrase was found, and the
change verdict for each pair. Page content is not stored there. The fetched
Markdown stays in the local `pagewatch_bench` database and is not committed,
because those pages belong to their owners.
