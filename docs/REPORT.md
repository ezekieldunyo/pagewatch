# Pagewatch on Context.dev: benchmark and change-detection report

Pagewatch is a self-hosted site-change monitor **built on Context.dev**:
Context.dev fetches each page and turns it into clean Markdown, and Pagewatch
adds scheduling, change detection, history and alerts on top. This report
measures both halves on real pages: how 19 public pages came back through
Context.dev, and how well Pagewatch's change detection told real changes from
noise on pairs of snapshots taken over 48 hours.

It reports two versions of the noise rules. **Rules v1** were evaluated on a
held-out set and did not generalize (precision 46.2%). **Rules v2** fix the
four causes found there, and were evaluated on a **new** held-out set
collected after they were frozen: new snapshots of the same 10 pages, so it
tests v2 over time on those pages, not on unseen sites. The two results are
shown side by side in [3.4](#34-rules-v1-and-v2-side-by-side).

Day-6 data collected 2026-12-05 03:52 UTC to 2026-12-07 03:53 UTC; held-out
set 2 collected 2026-12-07 04:52 UTC to 22:53 UTC. Every number in a
generated block below comes from committed files and is rebuilt by
`pnpm analyze` (see [Reproducing](#reproducing-these-numbers)).

## 1. TL;DR

<!-- analyze:tldr -->

- **Rules v1 on held-out set 1 (the first result):** on 50 consecutive snapshot pairs from 10 pages, labelled blind before the detector ran, Pagewatch alerted on 6/6 real changes (recall 100.0%) with precision 46.2%: 7 false alerts out of 43 noise pairs. The noise rules did not generalize to these pages.
- **Rules v2 on new snapshots of the same pages (held-out set 2, main v2 result):** on 30 new pairs labelled blind, Pagewatch with rules v2 had precision 100.0% (8/8) and recall 80.0% (8/10), with 0 false alerts out of 19 noise pairs. Rules v1 on the same pairs: precision 90.9%, recall 100.0%, 1 false alert. These are the pages whose noise v2 was written from, so this shows v2 holding up over time on them, not on unseen sites.
- **Rules v2 were built from held-out set 1**, which is therefore now a development set ("dev set 2"). On it, v2 has 0 false alerts instead of 7, with recall 100.0%; that shows the rules do what they were written for, not that they generalize.
- **Fetching:** 87/87 day-6 fetches succeeded and the key phrase was found in 87 of them, across docs, SPAs, shops and news (19 pages), at 1 credit per fetch.

<!-- /analyze:tldr -->

The short version: rules v1 caught every change a person said they'd want an
alert for, but also alerted on 7 of the 8 held-out pairs where text changed
without mattering. On new snapshots of the same pages (held-out set 2), rules
v2 had no false alerts but missed 2 of 10 pairs labelled real. Both missed
pairs contain only the kinds of change v2 was built to ignore (download
counters with a reordered list, and a rotated tag line); the labels are kept
as given ([3.6](#36-held-out-set-2-the-v2-result)). Held-out set 2 has only
one changed pair labelled noise, so it says little about v2's precision and
nothing about unseen sites.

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
[`bench/sites.json`](../bench/sites.json)) gave the **v1 result**: they were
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

### Day-6 credit plan (approved 2026-12-05, before any fetch)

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

### Protocol change after the first result (2026-12-07)

The v1 result showed the noise rules don't generalize. Rules v2 were then
written to fix the four causes in [section 4](#4-what-made-change-detection-hard),
by reading the day-6 false alerts. That has two consequences, and the report
keeps them visible rather than hiding them:

- **Held-out set 1 is now a development set ("dev set 2").** Its 50 pairs
  were looked at to write v2, so v2's score on them only shows that the rules
  do what they were written for. Its v1 score stays the first held-out result.
  The other 9 day-6 pages were looked at too and are also development data.
- **A new held-out set ("held-out set 2") judges v2.** The same 10 pages are
  fetched again, after v2 was committed and before any of the new snapshots
  were looked at. A person labels every changed pair with `pnpm bench:label`,
  blind to the detector, and only then does `pnpm bench:detect` run, with
  both rules versions. No rule is changed because of these pairs; any later
  change would make them development data too.
- **What held-out set 2 can and can't show.** Its snapshots are new, but its
  pages are not: they are the same 10 pages whose noise types (counters,
  compact times, the tag line, reordered lists) informed v2. So it tests
  whether v2 keeps working **over time on those pages**, as their content
  moves on. It does not test whether v2 generalizes **to unseen sites** with
  other kinds of noise; that needs a set of new pages (section 8).

| Held-out set 2 | Pages | When (from the first fetch) | Pairs                 |
| -------------- | ----: | --------------------------- | --------------------- |
| Rounds A–D     |    10 | +0 h, +6 h, +12 h, +18 h    | 3 a page, 30 in total |

**Credit plan for held-out set 2 (approved 2026-12-07).** 4 rounds of 10
plain scrapes is **40 credits**, plus 5 in reserve for retries, so the harness
stops at a **hard cap of 45**. The balance after day 6 was 909, so this is
about 5% of it. The same limits as day 6 apply (below). Credits actually used
are in [3.1](#31-fetching-through-contextdev): 40, with no retries.

**Schedule notes (held-out set 2).** Rounds A, C and D started within 3 s of
their due time. Round B started 4 minutes late: the collector stopped when
the session running it crashed, and was restarted by hand. No fetch was lost
or repeated.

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

| Run                         | Fetches | Failed | Credits used / cap | Per fetch | Balance before | Balance after |
| --------------------------- | ------: | -----: | -----------------: | --------: | -------------: | ------------: |
| 2026-12-05 (day 6)          |      87 |      0 |           87 / 100 |         1 |            998 |           909 |
| 2026-12-07 (held-out set 2) |      40 |      0 |            40 / 45 |         1 |            909 |           869 |

<!-- /analyze:credits -->

![Latency per fetch, by category: one dot per fetch with the median marked](img/latency.svg)

Every fetch succeeded and every page's key phrase came back, including the
five client-rendered pages (crates.io, the JavaScript version of
quotes.toscrape, Mastodon, Bluesky and the HN Algolia search). Latency is
client-measured and includes the network. Most fetches took 1 to 3 seconds;
the slowest were a 10.4 s fetch of web-scraping.dev and 6 to 7 s fetches of
the Mastodon and Bluesky profiles. Median sizes follow the page type: news
fronts and docs are large, product pages and SPAs small.

### 3.2 Rules v1 on held-out set 1 (the v1 result)

<!-- analyze:labels -->

| Pairs                                 | Total | Byte-identical | Real change | Noise | Unsure |
| ------------------------------------- | ----: | -------------: | ----------: | ----: | -----: |
| Held-out set 1 / dev set 2 (10 pages) |    50 |             35 |           6 |     8 |      1 |
| Other day-6 pages (9)                 |    18 |             13 |           0 |     3 |      2 |
| Held-out set 2 (10 pages)             |    30 |             18 |          10 |     1 |      1 |

<!-- /analyze:labels -->

**Held-out set 1, scored with rules v1** ("unsure" pairs excluded;
byte-identical pairs count as noise):

<!-- analyze:v1-result -->

| Detector                | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| ----------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Normalization only (v1) |           49 | 42.9% (6/14) | 100.0% (6/6) |                    18.6% (8/43) |      0 |
| Pagewatch (v1)          |           49 | 46.2% (6/13) | 100.0% (6/6) |                    16.3% (7/43) |      0 |

<!-- /analyze:v1-result -->

**The same, counting only the pairs whose bytes changed.** Byte-identical
pairs are easy (no detector alerts on them), so this is the harder view:

<!-- analyze:v1-changed -->

| Detector                | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| ----------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Normalization only (v1) |           14 | 42.9% (6/14) | 100.0% (6/6) |                    100.0% (8/8) |      0 |
| Pagewatch (v1)          |           14 | 46.2% (6/13) | 100.0% (6/6) |                     87.5% (7/8) |      0 |

<!-- /analyze:v1-changed -->

![Held-out set 1 pairs per page with rules v1: real changes alerted, false alerts, noise with no alert, unsure and byte-identical pairs](img/heldout-pairs.svg)

<!-- analyze:v1-pages -->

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

<!-- /analyze:v1-pages -->

**Reading it.** Recall was perfect on a small number of real changes (6, on
3 pages): new posts on simonwillison.net and LWN, and new content in the
Python docs (see [edge case 5.1](#51-docspythonorg-a-footnote-missing-from-three-extractions)).
Precision was low. Five pages produced no change at all in 48 hours, and
the 7 false alerts came from four pages: crates.io (3), Mastodon (2), LWN (1)
and simonwillison.net (1). Churn suppression removed one false alert: on
crates.io the download counters changed in 4 of 5 comparisons, so by the
fifth pair they were treated as noise.

### 3.3 Rules v2

Four new steps in [`src/diff/normalize.ts`](../src/diff/normalize.ts), one
per cause in section 4. Each one was written together with the cases it must
**not** hide, because a rule that hides real changes is worse than a noisy
one. All of them are in the development corpus
([`test/corpus/33`](../test/corpus) to `47`) and unit tests.

| Step               | Hides                                                                                        | Must still alert on (guard cases)                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `maskCounters`     | a number next to a counted noun: "1,204 Recent downloads", "comments: 14", "1,402 reviews"   | prices ("$31.41"), stock ("Only 9 left"), versions ("v1.0.228"), seats, years in a sentence                                      |
| `maskCompactTimes` | "2d", "5h", "1mo" as a whole link text, after a `•` `·` `\|` separator, before "ago"         | "3m long" (a length), "2D"/"4K" (upper case), model numbers                                                                      |
| `collapseLinkList` | a line of 3+ short links into the same section of one site (a tag line like "On [python] …") | a list of headlines (long link text), links to different sections or sites, a sentence with links, tag links turned into content |
| `sortListRuns`     | the same unordered list items in a new order                                                 | an item added to a reordered list; numbered lists (a ranking keeps its order)                                                    |

The app uses v2. `pnpm bench:detect` replays every run with both versions,
so each pair has a v1 and a v2 verdict.

### 3.4 Rules v1 and v2 side by side

The v1 column is the first held-out result. The v2 column is the new held-out
set, judged with the rules frozen before it was collected. The last column runs
v1 on the same new pairs, so v1 and v2 can also be compared on identical data.

<!-- analyze:comparison -->

|                                    | v1 result: held-out set 1, rules v1 | v2 result: held-out set 2, rules v2 | Held-out set 2, rules v1 (same pairs) |
| ---------------------------------- | ----------------------------------: | ----------------------------------: | ------------------------------------: |
| Pairs                              |              50 (35 byte-identical) |              30 (18 byte-identical) |                30 (18 byte-identical) |
| Labels                             |        6 real / 43 noise / 1 unsure |       10 real / 19 noise / 1 unsure |         10 real / 19 noise / 1 unsure |
| Precision                          |                        46.2% (6/13) |                        100.0% (8/8) |                         90.9% (10/11) |
| Recall                             |                        100.0% (6/6) |                        80.0% (8/10) |                        100.0% (10/10) |
| False alerts / noise pairs         |                        7/43 (16.3%) |                         0/19 (0.0%) |                           1/19 (5.3%) |
| False alerts / changed noise pairs |                         7/8 (87.5%) |                          0/1 (0.0%) |                          1/1 (100.0%) |

<!-- /analyze:comparison -->

### 3.5 Dev set 2: both rules on held-out set 1 (not evidence)

Rules v2 were written by reading these pairs' false alerts, so this table
shows that v2 removes the noise it was built for and misses no real change
there. It says nothing about new pages; that is 3.6's job.

<!-- analyze:devset2 -->

| Detector                                 | Scored pairs |    Precision |       Recall | False alerts (FP / noise pairs) | Missed |
| ---------------------------------------- | -----------: | -----------: | -----------: | ------------------------------: | -----: |
| Pagewatch, rules v1                      |           49 | 46.2% (6/13) | 100.0% (6/6) |                    16.3% (7/43) |      0 |
| Pagewatch, rules v2                      |           49 | 100.0% (6/6) | 100.0% (6/6) |                     0.0% (0/43) |      0 |
| Pagewatch, rules v1 (changed pairs only) |           14 | 46.2% (6/13) | 100.0% (6/6) |                     87.5% (7/8) |      0 |
| Pagewatch, rules v2 (changed pairs only) |           14 | 100.0% (6/6) | 100.0% (6/6) |                      0.0% (0/8) |      0 |

<!-- /analyze:devset2 -->

### 3.6 Held-out set 2 (the v2 result)

New snapshots of the same 10 pages, so this measures v2 over time on the pages
it was written from, not on unseen sites (see
[the protocol change](#protocol-change-after-the-first-result-2026-12-07)).

<!-- analyze:heldout2 -->

| Detector                | Scored pairs |     Precision |         Recall | False alerts (FP / noise pairs) | Missed |
| ----------------------- | -----------: | ------------: | -------------: | ------------------------------: | -----: |
| Normalization only (v1) |           29 | 90.9% (10/11) | 100.0% (10/10) |                     5.3% (1/19) |      0 |
| Pagewatch (v1)          |           29 | 90.9% (10/11) | 100.0% (10/10) |                     5.3% (1/19) |      0 |
| Normalization only (v2) |           29 |  100.0% (8/8) |   80.0% (8/10) |                     0.0% (0/19) |      2 |
| Pagewatch (v2)          |           29 |  100.0% (8/8) |   80.0% (8/10) |                     0.0% (0/19) |      2 |

**Counting only the pairs whose bytes changed:**

| Detector       | Scored pairs |     Precision |         Recall | False alerts (FP / noise pairs) | Missed |
| -------------- | -----------: | ------------: | -------------: | ------------------------------: | -----: |
| Pagewatch (v1) |           11 | 90.9% (10/11) | 100.0% (10/10) |                    100.0% (1/1) |      0 |
| Pagewatch (v2) |           11 |  100.0% (8/8) |   80.0% (8/10) |                      0.0% (0/1) |      2 |

![Held-out set 2 pairs per page with rules v2](img/heldout2-pairs.svg)

| Held-out page                       | Category               | Identical | Real, alerted | Real, missed | Noise, alerted | Noise, no alert | Unsure |
| ----------------------------------- | ---------------------- | --------: | ------------: | -----------: | -------------: | --------------: | -----: |
| docs.python.org/3/library/json.html | Docs                   |         3 |             0 |            0 |              0 |               0 |      0 |
| crates.io/crates/serde              | SPAs (client-rendered) |         0 |             0 |            1 |              0 |               1 |      1 |
| quotes.toscrape.com/js              | SPAs (client-rendered) |         3 |             0 |            0 |              0 |               0 |      0 |
| mastodon.social/@Mastodon           | SPAs (client-rendered) |         1 |             2 |            0 |              0 |               0 |      0 |
| adafruit.com/product/5813           | E-commerce             |         1 |             2 |            0 |              0 |               0 |      0 |
| blog.rust-lang.org                  | News / blogs           |         3 |             0 |            0 |              0 |               0 |      0 |
| lwn.net                             | News / blogs           |         1 |             2 |            0 |              0 |               0 |      0 |
| blog.cloudflare.com                 | News / blogs           |         3 |             0 |            0 |              0 |               0 |      0 |
| simonwillison.net                   | News / blogs           |         0 |             2 |            1 |              0 |               0 |      0 |
| blog.github.com/changelog           | News / blogs           |         3 |             0 |            0 |              0 |               0 |      0 |

<!-- /analyze:heldout2 -->

**Reading it.** The 11 scored changed pairs come from five pages. New posts
on LWN, simonwillison.net and Mastodon, and two changes to the Adafruit
product page, were alerted by both versions. The differences between v1 and
v2 are all on two pages, and each one was checked against the raw diff:

- **crates.io serde A→B, labelled real, missed by v2.** The only differences
  are the download counters (for example "496,973,728 Recent downloads"
  becoming "498,761,341") and the keyword and category lists coming back in
  a different order. The version heading, "serde v1.0.229", is the same in
  all four rounds. These are exactly the changes `maskCounters` and
  `sortListRuns` hide.
- **simonwillison.net B→C, labelled real, missed by v2.** The only
  difference is the rotating "On [tags]" line, which `collapseLinkList`
  hides.
- **crates.io serde C→D, labelled noise, and B→C, labelled unsure.** Both
  differ only in the download counters. v1 alerted on both, v2 on neither.
  This is v1's one false alert.

The labels are kept as given: they were committed before the detector ran,
and the protocol doesn't change labels afterwards. The labeller judged the
serde A→B pair, which has the reordered lists on top of the counters,
differently from the counter-only pairs on the same page. For reference, if
the two missed pairs were counted as noise, v2 would have precision 8/8 and
recall 8/8, and v1 precision 8/11 with recall 8/8. Either way, v2 alerted on
no counter-, tag-line- or order-only pair, and it missed no pair with any
other kind of change.

What this set can't show: it has only one changed pair labelled noise, so
v2's 0 false alerts rest on very little, and its pages are the ones v2 was
written from. The Mastodon C→D pair is also unusual; see
[edge case 5.3](#53-mastodonsocial-a-timeline-extracted-in-two-formats).

### 3.7 Pairs labelled "unsure" (not scored)

<!-- analyze:unsure -->

| Pair                                     | Set                | Pagewatch, rules v1   | Pagewatch, rules v2   |
| ---------------------------------------- | ------------------ | --------------------- | --------------------- |
| hn.algolia.com/?q=crawler A→B            | other day-6        | alerted (1 block(s))  | alerted (1 block(s))  |
| ifixit.com/products/pro-tech-toolkit B→C | other day-6        | alerted (54 block(s)) | alerted (41 block(s)) |
| simonwillison.net D→E                    | held-out 1 / dev 2 | alerted (5 block(s))  | alerted (5 block(s))  |
| crates.io/crates/serde B→C               | held-out 2         | alerted (2 block(s))  | no alert              |

<!-- /analyze:unsure -->

The held-out set 2 unsure pair, crates.io serde B→C, differs only in the
download counters; v2 doesn't alert on it. Both rules versions alerted on all
three day-6 unsure pairs. The
simonwillison.net pair is the
[video-title edge case](#52-simonwillisonnet-video-titles-that-come-and-go):
the posts didn't change, but the extraction did. The iFixit pair changed in
dozens of blocks: a new review pushed the others down the list, the review
counts went up, the FixBot question box reappeared and the related-products
strip rotated. The HN Algolia pair changed only one line, the result count and
query time. Whether a watcher wants those is a judgement call, which is why
they're kept apart.

### 3.8 Context: the other day-6 pages and the development corpus

**The 9 non-held-out day-6 pages** (2 pairs each; no real changes were
labelled). These were also read while writing v2, so they are development data
for v2:

<!-- analyze:other -->

| Detector            | Scored pairs |  Precision |    Recall | False alerts (FP / noise pairs) | Missed |
| ------------------- | -----------: | ---------: | --------: | ------------------------------: | -----: |
| Pagewatch, rules v1 |           16 | 0.0% (0/3) | n/a (0/0) |                    18.8% (3/16) |      0 |
| Pagewatch, rules v2 |           16 | 0.0% (0/3) | n/a (0/0) |                    18.8% (3/16) |      0 |

<!-- /analyze:other -->

v2 removes none of the three false alerts here: two on the Bluesky profile
(its "suggested accounts" box changes, which no v2 rule targets) and one on
the iFixit product page (rotating product and question widgets).

**Development corpus** ([`test/corpus/`](../test/corpus)): hand-written
cases the rules were built and tuned against: 32 from day 3, 15 added with
v2 (7 noise cases and 8 guard cases) and 5 added with v3 (countdowns and
participant counts as noise; a moved deadline and an added or removed item
as guards). A perfect score here shows the rules do what they were written to
do, nothing more. v3 has not been run on the benchmark pages.

<!-- analyze:corpus -->

| Rules | Cases | Real changes | Noise |      Precision |         Recall |
| ----- | ----: | -----------: | ----: | -------------: | -------------: |
| v1    |    52 |           25 |    27 |  73.5% (25/34) | 100.0% (25/25) |
| v2    |    52 |           25 |    27 |  92.6% (25/27) | 100.0% (25/25) |
| v3    |    52 |           25 |    27 | 100.0% (25/25) | 100.0% (25/25) |

<!-- /analyze:corpus -->

### 3.9 Rules v3 on both held-out sets (replayed 2026-12-12)

Rules v3 (countdowns, participant and listing counts, and a guard that stops
churn suppression from hiding changed dates, or added and removed items that
haven't come and gone before) were
written on 2026-12-12, after both held-out sets were collected and labelled.
They were not tuned on these pages. On 2026-12-12 the stored snapshots of both
sets were replayed through v1, v2 and v3 offline: no Context.dev calls, no
new fetches, and no labels changed.

**Frozen vs new.** The v1 and v2 rows below are the frozen verdicts from
`pnpm bench:detect` (2026-12-05 run detected 2026-12-07, 2026-12-07 run
detected 2026-12-08), unchanged. Before any v3 number was used, v1 and v2
were replayed in the same way and matched the frozen verdicts on all 98 pairs
(68 + 30). The v3 rows are new: `bench/results/*-detect-v3.json`. Set 1 is
the development set for v2 and therefore for v3 (see 3.5), so only set 2
says anything about v2 or v3 on pages they weren't built from.

<!-- analyze:rules-v3 -->

| Held-out set       | Rules | Numbers | Scored pairs |     Precision |         Recall | Noise pairs falsely alerted |
| ------------------ | ----- | ------- | -----------: | ------------: | -------------: | --------------------------: |
| Set 1 (2026-12-05) | v1    | frozen  |           49 |  46.2% (6/13) |   100.0% (6/6) |                        7/43 |
| Set 1 (2026-12-05) | v2    | frozen  |           49 |  100.0% (6/6) |   100.0% (6/6) |                        0/43 |
| Set 1 (2026-12-05) | v3    | new     |           49 |  100.0% (6/6) |   100.0% (6/6) |                        0/43 |
| Set 2 (2026-12-07) | v1    | frozen  |           29 | 90.9% (10/11) | 100.0% (10/10) |                        1/19 |
| Set 2 (2026-12-07) | v2    | frozen  |           29 |  100.0% (8/8) |   80.0% (8/10) |                        0/19 |
| Set 2 (2026-12-07) | v3    | new     |           29 |  100.0% (8/8) |   80.0% (8/10) |                        0/19 |

<!-- /analyze:rules-v3 -->

- **Same verdict as v2 on every pair of both sets.** v3 alerts on the same
  pairs as v2, so precision, recall and false alerts are identical on every
  page. The two set-2 misses are the same two pairs as v2's (crates.io
  serde A→B, simonwillison.net B→C): normalization leaves no changed block in
  either, so the churn guard has nothing to keep.
- **The new masks never fired.** On no pair did v3 change the normalized text
  or the changed-block count: none of these pages has a countdown, a
  participant count or a "Showing N" line. This replay shows that v3 doesn't
  break anything on these pages. It doesn't test the countdown rules on real
  pages; that needs pages that have countdowns.
- **One pair has a different diff: simonwillison.net E→F (set 1, labelled
  real).** Both versions alert, on 19 changed blocks. Five of them are removed
  `Play: <video title>` lines, the extraction noise from 5.2. v2 hid 4 of
  the 5, because earlier rounds had made their positions "noisy". v3 hides
  3: the three videos that appeared in round B and vanished in round D, so
  they have come and gone before. The other two appeared for the first time
  in round E. Their first disappearance can't be told apart from a real
  removal, so v3 shows them. The alert for this real change lists 2 lines
  that weren't real changes, where v2 listed 1. Verdicts and scores don't
  change. On a page where only such lines vanish, v3 alerts the first time a
  line goes and stays quiet on later repeats. None of the scored pairs here is
  like that (D→E, the only one, is labelled unsure and both versions alerted).
- **v3 was revised once on 2026-12-12.** The first v3 replay never hid an
  added or removed block, and this alert showed all 5 `Play:` lines.
  After that, v3 was changed to hide an added or removed line when the watch
  has seen that exact line both added and removed before (kept for 30 days)
  and its position is noisy. The v3 numbers above come from the revised
  rules; the scores were the same before and after.

## 4. What made change detection hard

Each false alert above was traced to its raw diff. Normalization already
removes the noise the development corpus covers (whitespace, tracking
parameters, "3 hours ago", copyright years, cookie and newsletter banners,
"Related articles" blocks). The held-out noise was of other kinds:

| Kind of noise              | Where (held-out set 1 pairs)       | Example                                                                                     | Rules v1                                                                               | Rules v2                                          |
| -------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Live counters              | crates.io (4 pairs), LWN (1)       | "492,566,007 Recent downloads" becomes "494,062,112"; "comments: 10" becomes "comments: 12" | Only by churn: crates.io's counters were suppressed on the 4th change in 5 comparisons | `maskCounters`                                    |
| Compact relative times     | Mastodon (2)                       | a post's age "2d" becomes "3d"                                                              | No: normalization matches "2 days ago", not "2d"                                       | `maskCompactTimes`                                |
| Rotating sidebar content   | simonwillison.net (1)              | the "On [tags]" line shows a different set of tags each fetch                               | No: it changed every round, but a page needs 5 comparisons before churn applies        | `collapseLinkList`                                |
| List items swapping places | crates.io (2, with the counters)   | the keyword and category lists come back in a different order                               | No: the block diff is order-sensitive                                                  | `sortListRuns`                                    |
| Extraction differences     | docs.python.org, simonwillison.net | see section 5                                                                               | No                                                                                     | No, on purpose: the watcher does see the new text |

Outside the held-out set, the same kinds showed up again: Bluesky's
"suggested accounts" list and a count on the profile, iFixit's "20 hours ago"
becoming "24 hours ago" next to rotating widgets, and the HN Algolia result
count. Those pairs still alert under v2: the rotating "suggested accounts"
box and iFixit's widgets are not covered by any v2 rule.

Two things v2 does not change:

- **Churn suppression still needs history.** It needs 5 comparisons per block,
  so a freshly added watch sends its first noisy alerts before it can learn.
  A warm-up period (or a first few silent fetches) would help.
- **Per-watch ignore patterns** remain the escape hatch for page-specific
  noise, like the Bluesky box.

## 5. Extraction edge cases worth sharing with Context.dev

Three cases where the Markdown changed between fetches although, as far as can
be told, the page itself did not (5.3 only partly). All are offered as feedback with the exact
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

### 5.3 mastodon.social: a timeline extracted in two formats

- **Page:** <https://mastodon.social/@Mastodon>, plain scrape, held-out set 2.
- **What happened:** between rounds C (2026-12-07 16:52 UTC) and D (22:52
  UTC) about 310 lines disappeared, including a new post about the
  Mastodon plushies and the rendered thread around it. The snapshots show an
  **extraction flicker, not a deleted post**:

  | Round (UTC)     | Lines | Post format                                   | Plushie post |
  | --------------- | ----: | --------------------------------------------- | ------------ |
  | A (12-07 04:52) |   107 | one raw-HTML line per post (`Mastodon<p>…`)   | not yet      |
  | B (12-07 10:56) |   107 | raw-HTML lines                                | not yet      |
  | C (12-07 16:52) |   394 | rendered Markdown: author, age, links, "Hide" | present, 13m |
  | D (12-07 22:52) |   107 | raw-HTML lines                                | present      |

  Round C is the odd one out: the same posts as round D, as a fully rendered
  timeline with a header, links, thread markers and buttons per post. In
  round D the plushie post is still there, as the first raw-HTML line.
  Compared with round B, round D differs only in the follower and post
  counts, post ages, the new plushie post, and the oldest post dropping off
  the end of the list. The post was published between rounds B and C (it
  was 13 minutes old in C), so B→C contains both a real new post and the
  format change.

- **Effect here:** both pairs were labelled _real change_, and both rules
  versions alerted on both. Measured against round B, the alert on C→D
  reports a change that a watcher already got on B→C.
- **Why it matters for monitoring:** the same timeline coming back in two
  very different shapes makes every block look changed, which no
  normalization rule can undo. A stable format for client-rendered timelines
  would help every diff-based client. Whether C or D is the intended output
  isn't known from outside.

## 6. Security design of Pagewatch

These protect the operator's Pagewatch install and server. None of them
involve testing Context.dev.

- **SSRF guard.** Every URL entered in the dashboard or API (watched pages and, most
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
- **ReDoS guard.** Per-watch ignore patterns are hand-written regexes. They
  are length- and count-limited, and run in a worker thread that is
  terminated after 100 ms
  ([`RegexRunner`](../src/diff/safe-regex.ts#L63)); the check still completes
  without the patterns and the watch shows a warning.
- **XSS-safe rendering.** Crawled pages are untrusted input. The dashboard
  renders all page content as text, ESLint bans `dangerouslySetInnerHTML` in
  the dashboard ([`eslint.config.js`](../eslint.config.js#L28)), and the
  server sends a strict Content Security Policy with no inline scripts or
  styles ([`helmetOptions`](../src/api/app.ts#L56)).
- **Admin session and local infrastructure.** Sessions, rate limits and job
  queues live in Redis, so docker-compose binds every port to 127.0.0.1 and
  Redis requires `REDIS_PASSWORD`
  ([`docker-compose.yml`](../docker-compose.yml#L27)). Login is limited to 5
  attempts a minute per client; behind a reverse proxy, `TRUST_PROXY` names
  the proxy so the limit counts real clients
  ([`TrustProxy`](../src/config.ts#L45)). `GET /health` shows the credit
  budget only to a logged-in admin, and a page over 2 MiB of Markdown is
  refused instead of stored
  ([`assertSnapshotSize`](../src/crawl/snapshot.ts#L54)). These came out of a
  self-audit; see [SECURITY.md](../SECURITY.md#self-audit-december-2026).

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

1. **Write down the labelling question's edge cases** (does a counter change
   with a reordered list count? a rotated tag line?) and have a second person
   label a sample, so the disagreement behind v2's two misses can be told
   apart from rule errors.
2. **Test v2 on new sites.** Held-out set 2 reuses the pages v2 was written
   from. A third held-out set of pages Pagewatch has never seen, chosen and
   frozen before any fetch and labelled blind the same way, would show
   whether the rules generalize to other sites and other kinds of noise.
3. **Context.dev monitors as a trigger** (section 7), verifying the
   `X-Context-Signature` header on incoming webhooks.
4. **Churn warm-up** for new watches.
5. **Per-watch `excludeSelectors`**, passed to Context.dev, so known noisy
   regions (a tag cloud, a "suggested accounts" box) are dropped at the
   source.
6. **A `fetch_attempts` table**, so the dashboard shows failed fetches and
   their latency, not only successful snapshots.

## Reproducing these numbers

All inputs are committed: [`bench/sites.json`](../bench/sites.json), and per
run (`2026-12-05` is day 6; held-out set 2 is the run started 2026-12-07)
`bench/results/<run>.json` (every fetch), `bench/labels/<run>.json` (the
human labels, tied to snapshot hashes) and
`bench/results/<run>-detect-v1.json` / `-detect-v2.json` / `-detect-v3.json`
(the detector's verdict per pair under each rules version; v3 added
2026-12-12, see 3.9).

```sh
pnpm analyze          # rebuild every generated block in this file and docs/img/*.svg
pnpm analyze --check  # fail if this file or a chart is out of date (also a test)
```

`pnpm analyze` makes no API calls and needs no database. Re-running the
detector itself (`pnpm bench:detect`) needs the local snapshot text, which is
not committed. It replays every rules version and rewrites all three
verdict files: the v1 and v2 verdicts come out the same (checked on
2026-12-12), only their `generatedAt` changes.
