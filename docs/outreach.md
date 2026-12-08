# Outreach drafts

Drafts for you to edit and send yourself. Anything in `[brackets]` is yours
to fill in. Check every number against [REPORT.md](REPORT.md) before posting
(they're current as of 2026-12-08), and make the repo public first so the
links work.

## LinkedIn / X post (under 120 words)

> My first change-detection rules were right on only 46% of their alerts.
>
> I built Pagewatch, a self-hosted site-change monitor on [@Context.dev
> handle], and measured it on real pages with labels I gave blind. The noise
> wasn't what I'd tested for: download counters, "2d"-style post ages, a
> rotating tag line, lists that reshuffle. After fixing those four, fresh
> snapshots of the same pages gave 0 false alerts in 19 noise pairs, but 2 of
> 10 real changes were missed. Small sample; unseen sites are next.
>
> I also found a Mastodon timeline that came back in two different formats
> six hours apart, which makes any diff-based monitor see about 300 changed lines.
>
> Code, report and demo: [repo link] · [video link]

(119 words with the placeholders as written. On X, drop the Mastodon paragraph.)

## DM / email to the Context.dev founder (under 100 words)

> Subject: Pagewatch, a self-hosted change monitor on Context.dev
>
> Hi [founder's first name],
>
> I'm [your name], [one line: e.g. a final-year CS student at [school]]. I
> built Pagewatch, a self-hosted site-change monitor on your scrape API, and
> benchmarked it on real pages.
>
> A finding for your team: mastodon.social/@Mastodon came back as a
> rendered timeline in one fetch and as one raw-HTML line per post six hours
> later (2026-12-07, 16:52 and 22:52 UTC), same posts. Details: report
> section 5.3.
>
> Repo: [repo link] · Video: [video link]
>
> I'd love to talk about the [backend (web crawling) / developer relations]
> role.
>
> [your name]

(Under 100 words including the subject line; check again once the placeholders are filled. No attachments.)

## Application note for the role

> I'm applying for the [Backend Engineer, Web Crawling / Developer Relations]
> role. Over 7 days I built Pagewatch ([repo link]), an open-source,
> self-hostable site-change monitor on the Context.dev scrape API: a Fastify
> API, BullMQ workers on Redis, Postgres with Drizzle, a React dashboard, and
> signed webhook, Slack and email alerts through an outbox. All user-supplied
> URLs pass an SSRF guard with DNS pinning; the CI runs about 500 tests
> against real Postgres and Redis.
>
> The part I'd most like to discuss is the benchmark ([report link]): 127
> fetches over two runs, blind human labels, and an honest held-out result
> that showed my first noise rules didn't generalize, then a second held-out
> set for the fixed rules. It also records three extraction edge cases from
> real pages that may be useful to your team.
>
> [One or two sentences on why Context.dev and this role, in your words.]
>
> [your name] · [email] · [LinkedIn or GitHub]
