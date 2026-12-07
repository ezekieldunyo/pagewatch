# Pagewatch on Context.dev: benchmark and change-detection report

Pagewatch is a self-hosted site-change monitor **built on Context.dev**:
Context.dev fetches each page and turns it into clean Markdown, and Pagewatch
adds scheduling, change detection, history and alerts on top. This report
measures both halves on real pages: how 19 public pages came back through
Context.dev, and how well Pagewatch's change detection told real changes from
noise on pairs of snapshots taken over 48 hours.

Data collected 2026-12-05 03:52 UTC to 2026-12-07 03:53 UTC. Every number in a
generated block below comes from committed files and is rebuilt by
`pnpm analyze` (see [Reproducing](#reproducing-these-numbers)).

## 1. TL;DR

<!-- analyze:tldr -->

- **Held-out change detection (main result):** on 50 consecutive snapshot pairs from 10 pages, labelled blind by a person before the detector ran, Pagewatch alerted on 6/6 real changes (recall 100.0%) with precision 46.2%: 7 false alerts out of 43 noise pairs. 1 pair labelled "unsure" is not scored.
- **Where the noise came from:** 35 of the 50 held-out pairs were byte-identical. Of the 8 that changed but were labelled noise, normalization alone flagged 8 and churn suppression removed 1. What the remaining noise was is in "What made change detection hard" below.
- **Fetching:** 87/87 fetches succeeded and the key phrase was found in 87 of them, across docs, SPAs, shops and news (19 pages). Each fetch cost 1 credit; the run used 87.
- **Development corpus (context only):** 32 hand-written cases, precision 100.0% and recall 100.0%. The rules were tuned on these, so they are not evidence that the rules generalize; the held-out numbers are.

<!-- /analyze:tldr -->

The short version: Pagewatch caught every change a person said they'd want an
alert for, but it also alerted on 7 of the 8 held-out pairs where text changed
without mattering. Normalization and churn suppression handle the noise they
were built for; the noise on these pages was mostly of other kinds (section 4).

## 2. Setup

### What was measured

- **Fetching through Context.dev:** latency, success, Markdown size, credits,
  and whether the page's main content came back. "Main content present" is a
  key phrase per page, checked in a real browser beforehand, appearing in the
  Markdown.
- **Change detection:** consecutive snapshots of the same page form a pair.
  A person labelled every pair whose bytes differed by answering one
  question, "Would someone watching this page want an alert?", with _real
  change_, _noise_ or _unsure_. Byte-identical pairs need no label and count as
  noise. Only after every pair was labelled, and the labels were committed,
  did Pagewatch's detector run on them.
- **Two detectors are compared**, both from Pagewatch's real pipeline replayed
  on the stored snapshots:
  - _Normalization only_: alert whenever the normalized page's hash changes.
    This is the baseline a hash-based monitor would give.
  - _Pagewatch_: normalization plus churn suppression, which leaves out
    blocks that changed in 4 of the last 5 comparisons
    ([`src/diff/churn.ts`](../src/diff/churn.ts)).

### Rounds, held-out set and sample size

| Rounds  | Pages | When (from the first fetch) | Purpose                         |
| ------- | ----: | --------------------------- | ------------------------------- |
| A, B, C |    19 | +0 h, +4 h, +8 h            | fetch benchmark, 2 pairs a page |
| D, E, F |    10 | +24 h, +36 h, +48 h         | held-out pages: 5 pairs a page  |

The 10 held-out pages (`heldOut: true` in
[`bench/sites.json`](../bench/sites.json)) are the **main result**: they were
chosen before any fetch to mix pages that change for real (news fronts, a
changelog, a shop) with pages that shouldn't change (Python docs, a static
quotes page), and no detection rule was changed after seeing them. The other
9 pages' pairs were labelled the same way and are reported separately as
context. The day-3 development corpus, which the rules were tuned on, is
reported last and only as context.

**This is a small sample.** 87 fetches and 68 pairs are enough to see how
each category behaves and which kinds of noise occur, not to give tight
percentiles: p95 latency over 15 to 30 fetches is the highest or second
highest value. Every table gives its n.

**Schedule notes.** The collector was restarted after reboots of the machine
running it. Round C started 2 minutes late; the other rounds started within a
minute of their due time. Pairs compare snapshots, not times, so this changes
no result.

### Credit plan (approved 2026-12-05, before any fetch)

**Budget.** The last balance the API reported was **998 credits**
(`key_metadata.credits_remaining` on the 2026-12-04 fetch). The project rule
for day 6 is to use at most half of what's left, so the ceiling was **499**.
The plan used **at most 100** (about 10% of the balance), leaving room for the
demo and for re-runs.

| Run                         | Pages | Fetches each | Credits (1 per scrape) | When                     |
| --------------------------- | ----: | -----------: | ---------------------: | ------------------------ |
| Rounds A–C: benchmark       |    19 |            3 |                     57 | start, +4 h, +8 h        |
| Rounds D–F: held-out corpus |    10 |            3 |                     30 | +24 h, +36 h, +48 h      |
| Reserve (retries, re-runs)  |       |              |                     13 | only if needed           |
| **Hard cap**                |       |              |                **100** | the harness stops at 100 |

The run used exactly the planned 87 credits; the reserve was not touched
(table in [3.1](#31-fetching-through-contextdev)).

**Limits the harness enforced.**

- Plain scrapes only (1 credit): no JSON extraction or browser actions.
- One request at a time, at least 6.5 s between requests (under 10 per
  minute), and at least 10 s between two requests to the same host.
- A stop once the credits spent (as the API reports them) reach the cap, and
  on a payment or authentication error.
- Credits used and remaining logged after every fetch.

### Pre-flight checks (2026-12-05, no credits used)

The proposed list had 20 pages. Six were swapped or dropped after the checks
below, which left 19 pages. Pages that the terms forbid or that robots.txt
blocks were never fetched.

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
    practice. They are friendlier than real shops, which flatters the
    e-commerce numbers a little.
- **Key phrases:** every page was opened in a real browser, which runs
  JavaScript, and its key phrase was confirmed present. Phrases are matched
  case-insensitively, ignoring whitespace, quote style and Markdown emphasis.
  For news front pages the phrase checks the page shell rather than a specific
  article, because articles rotate, so "content present" is a weaker signal
  there.

**What is stored.** The committed results hold measurements and hashes only:
latency, size, error type, credits, whether the key phrase was found, the
labels and the detector's verdicts. The fetched Markdown stays in a local,
git-ignored folder (`bench/snapshots/`), because those pages belong to their
owners.

## 3. Results

### 3.1 Fetching through Context.dev

<!-- analyze:fetch -->

| Category               | Pages | Fetches |      Succeeded | Key phrase found | p50 latency (ms) | p95 latency (ms) | Median Markdown (chars) |
| ---------------------- | ----: | ------: | -------------: | ---------------: | ---------------: | ---------------: | ----------------------: |
| Docs                   |     5 |      18 | 100.0% (18/18) |   100.0% (18/18) |            1,216 |            2,582 |                  31,743 |
| SPAs (client-rendered) |     5 |      24 | 100.0% (24/24) |   100.0% (24/24) |            1,812 |            6,681 |                   4,232 |
| E-commerce             |     4 |      15 | 100.0% (15/15) |   100.0% (15/15) |            1,616 |           10,434 |                   8,701 |
| News / blogs           |     5 |      30 | 100.0% (30/30) |   100.0% (30/30) |            1,053 |            2,067 |                  43,559 |

<!-- /analyze:fetch -->

<!-- analyze:credits -->

| Fetches | Failed | Credits used | Credits per fetch | Balance before | Balance after |
| ------: | -----: | -----------: | ----------------: | -------------: | ------------: |
|      87 |      0 |           87 |                 1 |            998 |           909 |

<!-- /analyze:credits -->

![Latency per fetch, by category: one dot per fetch with the median marked](img/latency.svg)

Every fetch succeeded and every page's key phrase came back, including the
five client-rendered pages (crates.io, the JavaScript version of
quotes.toscrape, Mastodon, Bluesky and the HN Algolia search). Latency is
client-measured and includes the network. Most fetches took 1 to 3 seconds;
the slowest were a 10.4 s fetch of web-scraping.dev and 6 to 7 s fetches of
the Mastodon and Bluesky profiles. Median sizes follow the page type: news
fronts and docs are large, product pages and SPAs small.

### 3.2 Change detection on the held-out pages (main result)

<!-- analyze:labels -->

| Pairs               | Total | Byte-identical | Real change | Noise | Unsure |
| ------------------- | ----: | -------------: | ----------: | ----: | -----: |
| Held-out (10 pages) |    50 |             35 |           6 |     8 |      1 |
| Other pages (9)     |    18 |             13 |           0 |     3 |      2 |
| All                 |    68 |             48 |           6 |    11 |      3 |

<!-- /analyze:labels -->

**Held-out pairs, scored** ("unsure" pairs excluded; byte-identical pairs
count as noise):

<!-- analyze:heldout -->

| Detector                          | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| --------------------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Normalization only                |           49 | 42.9% (6/14) | 100.0% (6/6) |                    18.6% (8/43) |      0 |
| Pagewatch (normalization + churn) |           49 | 46.2% (6/13) | 100.0% (6/6) |                    16.3% (7/43) |      0 |

<!-- /analyze:heldout -->

**The same, counting only the pairs whose bytes changed.** Byte-identical
pairs are easy (no detector alerts on them), so this is the harder view:

<!-- analyze:heldout-changed -->

| Detector                          | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| --------------------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Normalization only                |           14 | 42.9% (6/14) | 100.0% (6/6) |                    100.0% (8/8) |      0 |
| Pagewatch (normalization + churn) |           14 | 46.2% (6/13) | 100.0% (6/6) |                     87.5% (7/8) |      0 |

<!-- /analyze:heldout-changed -->

![Held-out pairs per page: real changes alerted, false alerts, noise with no alert, unsure and byte-identical pairs](img/heldout-pairs.svg)

<!-- analyze:pages -->

| Held-out page                       | Category               | Identical | Real, alerted | Real, missed | Noise, alerted | Noise, no alert | Unsure |
| ----------------------------------- | ---------------------- | --------: | ------------: | -----------: | -------------: | --------------: | -----: |
| docs.python.org/3/library/json.html | Docs                   |         4 |             1 |            0 |              0 |               0 |      0 |
| crates.io/crates/serde              | SPAs (client-rendered) |         1 |             0 |            0 |              3 |               1 |      0 |
| quotes.toscrape.com/js              | SPAs (client-rendered) |         5 |             0 |            0 |              0 |               0 |      0 |
| mastodon.social/@Mastodon           | SPAs (client-rendered) |         3 |             0 |            0 |              2 |               0 |      0 |
| adafruit.com/product/5813           | E-commerce             |         5 |             0 |            0 |              0 |               0 |      0 |
| blog.rust-lang.org                  | News / blogs           |         5 |             0 |            0 |              0 |               0 |      0 |
| lwn.net                             | News / blogs           |         2 |             2 |            0 |              1 |               0 |      0 |
| blog.cloudflare.com                 | News / blogs           |         5 |             0 |            0 |              0 |               0 |      0 |
| simonwillison.net                   | News / blogs           |         0 |             3 |            0 |              1 |               0 |      1 |
| blog.github.com/changelog           | News / blogs           |         5 |             0 |            0 |              0 |               0 |      0 |

<!-- /analyze:pages -->

**Reading it.** Recall was perfect on a small number of real changes (6, on
3 pages): new posts on simonwillison.net and LWN, and new content in the
Python docs (see [edge case 5.1](#51-docspythonorg-a-footnote-missing-from-three-extractions)).
Precision was low. Five pages produced no change at all in 48 hours, and
the 7 false alerts came from four pages: crates.io (3), Mastodon (2), LWN (1)
and simonwillison.net (1). Churn suppression removed one false alert: on
crates.io the download counters changed in 4 of 5 comparisons, so by the
fifth pair they were treated as noise.

### 3.3 Pairs labelled "unsure" (not scored)

<!-- analyze:unsure -->

| Pair                                     | Set      | Normalization only | Pagewatch             |
| ---------------------------------------- | -------- | ------------------ | --------------------- |
| hn.algolia.com/?q=crawler A→B            | other    | changed            | alerted (1 block(s))  |
| ifixit.com/products/pro-tech-toolkit B→C | other    | changed            | alerted (54 block(s)) |
| simonwillison.net D→E                    | held-out | changed            | alerted (5 block(s))  |

<!-- /analyze:unsure -->

Pagewatch alerted on all three. The simonwillison.net pair is the
[video-title edge case](#52-simonwillisonnet-video-titles-that-come-and-go):
the posts didn't change, but the extraction did. The iFixit pair changed in 54
blocks: a new review pushed the others down the list, the review counts went
up, the FixBot question box reappeared and the related-products strip
rotated. The HN Algolia pair changed only one line, the result count and
query time. Whether a
watcher wants those is a judgement call, which is why they're kept apart.

### 3.4 Context: the other pages, all pairs, and the development corpus

**The 9 non-held-out pages** (2 pairs each; no real changes were labelled):

<!-- analyze:other -->

| Detector                          | Scored pairs |  Precision |    Recall | False alerts (FP / noise pairs) | Missed |
| --------------------------------- | -----------: | ---------: | --------: | ------------------------------: | -----: |
| Normalization only                |           16 | 0.0% (0/3) | n/a (0/0) |                    18.8% (3/16) |      0 |
| Pagewatch (normalization + churn) |           16 | 0.0% (0/3) | n/a (0/0) |                    18.8% (3/16) |      0 |

<!-- /analyze:other -->

**All 68 pairs together:**

<!-- analyze:all -->

| Detector                          | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| --------------------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Normalization only                |           65 | 35.3% (6/17) | 100.0% (6/6) |                   18.6% (11/59) |      0 |
| Pagewatch (normalization + churn) |           65 | 37.5% (6/16) | 100.0% (6/6) |                   16.9% (10/59) |      0 |

<!-- /analyze:all -->

**Day-3 development corpus** ([`test/corpus/`](../test/corpus)): hand-written
cases the normalization rules were built and tuned against. A perfect score
here shows the rules do what they were written to do; the held-out numbers
above show how far that carries to pages nobody tuned for.

<!-- analyze:corpus -->

| Cases | Real changes | Noise |      Precision |         Recall |
| ----: | -----------: | ----: | -------------: | -------------: |
|    32 |           14 |    18 | 100.0% (14/14) | 100.0% (14/14) |

<!-- /analyze:corpus -->

## 4. What made change detection hard

Each false alert above was traced to its raw diff. Normalization already
removes the noise the development corpus covers (whitespace, tracking
parameters, "3 hours ago", copyright years, cookie and newsletter banners,
"Related articles" blocks). The held-out noise was of other kinds:

| Kind of noise              | Where (held-out pairs)             | Example                                                                                     | Handled?                                                                               |
| -------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Live counters              | crates.io (4 pairs), LWN (1)       | "492,566,007 Recent downloads" becomes "494,062,112"; "comments: 10" becomes "comments: 12" | Only by churn: crates.io's counters were suppressed on the 4th change in 5 comparisons |
| Compact relative times     | Mastodon (2)                       | a post's age "2d" becomes "3d"                                                              | No: normalization matches "2 days ago", not "2d"                                       |
| Rotating sidebar content   | simonwillison.net (1)              | the "On [tags]" line shows a different set of tags each fetch                               | No: it changed every round, but a page needs 5 comparisons before churn applies        |
| List items swapping places | crates.io (2, with the counters)   | the keyword and category lists come back in a different order                               | No: the block diff is order-sensitive                                                  |
| Extraction differences     | docs.python.org, simonwillison.net | see section 5                                                                               | No, and arguably shouldn't be hidden: the watcher does see the new text                |

Outside the held-out set, the same kinds showed up again: Bluesky's
"suggested accounts" list and a count on the profile, iFixit's "20 hours ago"
becoming "24 hours ago" next to rotating widgets, and the HN Algolia result
count.

What this suggests, without tuning anything against these pairs (by the
protocol, any rule changed because of them moves those pairs into the
development set):

- **Numbers that only count things** ("N downloads", "comments: N",
  "N results") are the biggest single source. A per-watch option to ignore
  numbers inside a block, or a built-in "counter" rule, would remove most of
  it. Per-watch ignore patterns already exist and would handle each case today.
- **Churn suppression needs history.** It needs 5 comparisons per block, so a
  freshly added watch sends its first noisy alerts before it can learn.
  A warm-up period (or a first few silent fetches) would help.
- **Order-insensitive comparison for lists** would catch reordered tag and
  category lists.

## 5. Extraction edge cases worth sharing with Context.dev

Two cases where the Markdown changed between fetches although, as far as can
be told, the page itself did not. Both are offered as feedback with the exact
pages and times, so they can be reproduced; neither caused a failed fetch.
Neither involved any testing of Context.dev's systems: these are ordinary
scrapes from the benchmark above.

### 5.1 docs.python.org: a footnote missing from three extractions

- **Page:** <https://docs.python.org/3/library/json.html>, plain scrape.
- **What happened:** in rounds A, B and C (2026-12-05, 03:52, 07:52 and 11:52
  UTC) the Markdown ended at an empty "Footnotes" heading. The three
  extractions are byte-identical (37,062 bytes). In round D (2026-12-06 03:52
  UTC) the footnote under it was present: the note on the RFC 7159 errata
  about U+2028 and U+2029 characters, 314 bytes more. Nothing else differed.
- **Likely cause:** the page very likely didn't change. Whether its absence came from
  extraction or from what the site served at the time isn't known from
  outside.
- **Effect here:** Pagewatch alerted on C→D, and the pair is labelled _real
  change_ because a watcher sees a new paragraph. If it were counted as noise
  instead, held-out Pagewatch precision would be 5 of 13 alerts rather than
  6 of 13. The labels were not changed after the detector ran.

### 5.2 simonwillison.net: video titles that come and go

- **Page:** <https://simonwillison.net/> (the homepage), plain scrape.
- **What happened:** five existing posts embed YouTube videos. Some
  extractions include a `Play: <video title>` line under those posts, others
  don't, with the posts unchanged:

  | Round (UTC)     | `Play:` lines | Notes                               |
  | --------------- | ------------: | ----------------------------------- |
  | A (12-05 03:52) |             0 |                                     |
  | B (12-05 07:52) |             4 | 3 videos, one of them listed twice  |
  | C (12-05 11:52) |             4 | same as B                           |
  | D (12-06 03:52) |             0 |                                     |
  | E (12-06 15:52) |             5 | B's 3 videos once each, plus 2 more |

- **Effect here:** the D→E pair differs only in those five lines and the
  site's own rotating tag line. It was labelled _unsure_ and is not scored.
  Pagewatch alerted on it.
- **Why it matters for monitoring:** an embed's title appearing and
  disappearing looks like a content change to any diff-based monitor. Stable
  output for embeds (always the title, or never) would remove this class of
  noise for every client.

## 6. Security design of Pagewatch

These protect Pagewatch's own users and server. None of them involve testing
Context.dev.

- **SSRF guard.** Every user-supplied URL (watched pages and, most
  importantly, webhook destinations that Pagewatch fetches itself) is resolved
  and refused if any address is private, loopback, link-local or otherwise
  non-public ([`resolveSafeUrl`](../src/security/url-safety.ts#L143)). The
  connection is then pinned to the checked addresses, so a DNS answer can't
  change between the check and the request
  ([`pinnedLookup`](../src/security/url-safety.ts#L209)). Redirects are
  followed by hand, at most 3, and every hop is checked again
  ([`safeFetch`](../src/security/url-safety.ts#L236)).
- **Webhook signing and replay protection.** Each webhook carries
  `Pagewatch-Signature: v1=<HMAC-SHA256 of "timestamp.body">` and the
  timestamp it signs, with a per-destination secret
  ([`src/alerts/signing.ts`](../src/alerts/signing.ts)). Receivers reject
  timestamps more than 5 minutes off, so a captured request can't be replayed
  later. Secrets are encrypted at rest (AES-256-GCM). Delivery uses an outbox
  with a stable `Pagewatch-Delivery-Id` so receivers can deduplicate retries.
- **ReDoS guard.** Per-watch ignore patterns are user-written regexes. They
  are length- and count-limited, and run in a worker thread that is
  terminated after 100 ms
  ([`RegexRunner`](../src/diff/safe-regex.ts#L63)); the check still completes
  without the patterns and the watch shows a warning.
- **XSS-safe rendering.** Crawled pages are untrusted input. The dashboard
  renders all page content as text, ESLint bans `dangerouslySetInnerHTML` in
  the dashboard ([`eslint.config.js`](../eslint.config.js#L28)), and the
  server sends a strict Content Security Policy with no inline scripts or
  styles ([`helmetOptions`](../src/api/app.ts#L49)).

## 7. How Pagewatch relates to Context.dev monitors

Context.dev has its own hosted monitors (`POST /v1/monitors`) with exact or
AI-judged change detection and signed webhooks. Pagewatch is not an
alternative to them; it is a different trade-off for people who want to
self-host. It polls through Context.dev's scrape API because a self-hosted
install keeps its own noise rules and full snapshots, and because a laptop
install has no public HTTPS endpoint for a monitor's webhook to reach. A
natural next step is to use Context.dev monitors as the _trigger_: let the
monitor decide when a page changed, and have Pagewatch fetch, diff, store and
alert from there.

## 8. What I'd build next

1. **Counter and compact-time handling** (section 4), evaluated on a new
   held-out set, since these pairs can no longer be used to judge a rule
   built from them.
2. **Context.dev monitors as a trigger** (section 7), verifying the
   `X-Context-Signature` header on incoming webhooks.
3. **Churn warm-up** for new watches, and **order-insensitive list
   comparison**.
4. **Per-watch `excludeSelectors`**, passed to Context.dev, so known noisy
   regions (a tag cloud, a "suggested accounts" box) are dropped at the
   source.
5. **A `fetch_attempts` table**, so the dashboard shows failed fetches and
   their latency, not only successful snapshots.

## Reproducing these numbers

All inputs are committed: [`bench/sites.json`](../bench/sites.json),
[`bench/results/2026-12-05.json`](../bench/results/2026-12-05.json) (every
fetch), [`bench/labels/2026-12-05.json`](../bench/labels/2026-12-05.json) (the
human labels, tied to snapshot hashes) and
[`bench/results/2026-12-05-detect.json`](../bench/results/2026-12-05-detect.json)
(the detector's verdict per pair).

```sh
pnpm analyze          # rebuild every generated block in this file and docs/img/*.svg
pnpm analyze --check  # fail if this file or a chart is out of date (also a test)
```

`pnpm analyze` makes no API calls and needs no database. Re-running the
detector itself (`pnpm bench:detect`) needs the local snapshot text, which is
not committed.
