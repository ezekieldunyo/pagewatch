# Context.dev API notes

What Pagewatch relies on, from Context.dev's own docs (read 2026-12-04).
If anything here disagrees with the live docs, the docs win: update this file
and `src/contextdev/`.

Sources:

- Scrape endpoint reference: <https://docs.context.dev/api-reference/web-scraping/scrape.md>
- Quickstart: <https://docs.context.dev/quickstart.md>
- Credits: <https://docs.context.dev/account/credits.md>
- Rate limits: <https://docs.context.dev/optimization/rate-limits.md>
- Billing and plan limits: <https://docs.context.dev/account/billing.md>
- SDKs: <https://docs.context.dev/sdks.md>
- Docs index: <https://docs.context.dev/>

## Endpoint: URL to Markdown

There is no separate "markdown" endpoint. One endpoint, **Scrape**, returns any
mix of formats selected with a `formats` object.

```
POST https://api.context.dev/v1/web/scrape
Authorization: Bearer <CONTEXTDEV_API_KEY>
Content-Type: application/json
```

Request body fields we use:

| Field                          | Value we send           | Why                                                                                         |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------- |
| `url`                          | the watched URL         | required; must match `^https?://`                                                           |
| `formats`                      | `{ "markdown": true }`  | the only output we need (default is markdown when omitted)                                  |
| `sharedParams.mainContentOnly` | `true`                  | drops nav, headers, footers, sidebars: less noise for diffing                               |
| `maxAgeMs`                     | `0`                     | default is a 3-day cache (259200000 ms); a monitor needs the live page                      |
| `timeoutOpts.milliseconds`     | client timeout minus 5s | server-side deadline (1 to 300000 ms); Context.dev answers 408 instead of us aborting blind |

Other options worth knowing about later: `markdownParams.includeLinks` (default
true), `markdownParams.includeImages` (default false),
`sharedParams.dismissCookies` (default true), `sharedParams.excludeSelectors`
(up to 50 CSS selectors, useful for noise filtering on day 3),
`sharedParams.waitFor` (ms or CSS selector, default 500 ms).

**JSON:** set `formats.json = true` with `jsonParams.schema` (a JSON Schema for
a top-level object, up to 50 KB) and optional `jsonParams.instructions`. The
result is in `json.data`. It costs +4 credits on success, so we don't use it yet.

## Response

Every output (`markdown`, `html`, `json`, ...) has the same envelope:
`{ requested, success, data }`, plus `error_code` and `message` when that
output failed. Top level also has `url`, `metadata` (e.g. `title`),
`cache_metadata` (`status`, `age_ms`), `request_id`, `key_metadata`, and
`isPartial` when some outputs failed.

Trimmed example from the reference (`src/contextdev/fixtures/example-com.json`
holds the full one):

```json
{
  "url": "https://example.com/",
  "markdown": { "requested": true, "success": true, "data": "# Example Domain" },
  "metadata": { "title": "Example Domain" },
  "request_id": "d7aa1c3a-38d2-4fb5-92c8-0f0cac3efa37",
  "cache_metadata": { "status": "miss", "age_ms": 0 },
  "key_metadata": { "credits_consumed": 1, "credits_remaining": 999 }
}
```

Note: a 200 can still contain a failed output (e.g. `markdown.success: false`
with `error_code: "REQUEST_TIMEOUT"` or `"WEBSITE_BLOCKED"`). The client treats
that as `FetchFailed`.

## Authentication

`Authorization: Bearer ctxt_secret_...`. Keys come from
<https://context.dev/dashboard/api-keys>. A keyless mode also exists for
basic scrapes with tighter rate limits; Pagewatch always sends a key.

## Errors

Error body (`ErrorResponse`): `error_code`, `message` (a string, or an array of
`{code, path, message}` for validation errors), `request_id`, plus optional
`error_data`, `key_metadata`, `required_permission`, `signup_url`.

| Status        | Meaning                                                       | Pagewatch error                            | Retried?                        |
| ------------- | ------------------------------------------------------------- | ------------------------------------------ | ------------------------------- |
| 400           | invalid request, non-public URL, bad options                  | `FetchFailed`                              | no                              |
| 401           | invalid key                                                   | `AuthError`                                | no                              |
| 402           | out of credits (`USAGE_EXCEEDED`)                             | `FetchFailed` (errorCode `USAGE_EXCEEDED`) | no                              |
| 403           | plan/permission/policy (`PAID_PLAN_REQUIRED`, ...)            | `AuthError`                                | no                              |
| 408           | did not finish within `timeoutOpts.milliseconds`              | `Timeout`                                  | no                              |
| 429           | rate or concurrency limit (`RATE_LIMITED`), see `Retry-After` | `RateLimited`                              | no (the queue backs off, day 2) |
| 5xx           | server error ("retry the request")                            | `FetchFailed`                              | once, jittered                  |
| network error |                                                               | `FetchFailed` (status `null`)              | once, jittered                  |
| our 30s abort |                                                               | `Timeout`                                  | no                              |

## Rate limits

From the billing and rate-limit pages:

- Concurrency limits per plan: Free 2, Developer 10, Pro 100, Growth 250,
  Scale 500. Free orgs also get 10 requests per minute across the org.
- Older orgs may still have per-minute limits (Free 10 to 30/min, Developer
  60/min, ...).
- Response headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`,
  `X-RateLimit-Reset` (per-minute mode only), `X-RateLimit-Mode`
  (`concurrency`), `Retry-After` (seconds, on 429), `X-Request-Id`.

For Pagewatch on the free plan: the worker (day 2) should run at most 2
fetches at once.

## Credits

- Scrape costs **1 credit** (2 with browser actions). JSON extraction +4,
  highlights +1.
- Failed requests are not billed ("if every output fails, no charge applies").
- Every JSON response reports `key_metadata.credits_consumed` and
  `key_metadata.credits_remaining`. We store `credits_consumed` on each
  snapshot as `credits_used`.
- The credits page also mentions an `X-Credits-Used` response header, but the
  Scrape reference doesn't list it. We use it only as a fallback.
- Free plan: 1,000 credits a month (the project plan assumed about 500).
- `GET /v1/org/usage` returns the balance (not used yet).

## SDK

There is an official npm package, `context.dev` (Node 20+). We call the REST
API with `fetch` instead: it keeps dependencies small, lets us control
timeouts and retries precisely, and is easy to mock in tests. The SDK retries
twice on 408/409/429/5xx by default, which would fight our queue's backoff.

## Monitors and webhooks (read 2026-12-04, day 2)

Sources: <https://docs.context.dev/monitors/overview.md>,
<https://docs.context.dev/monitors/targets.md>,
<https://docs.context.dev/monitors/schedules.md>,
<https://docs.context.dev/monitors/runs-and-changes.md>,
<https://docs.context.dev/monitors/webhooks.md>,
<https://docs.context.dev/monitors/limits-and-errors.md>,
<https://docs.context.dev/webhooks.md>, the `api-reference/monitors/*` pages,
and the credits and billing pages.

Context.dev has its own hosted monitors: `POST /v1/monitors` with a `target`
(`page`, `sitemap`, `extract` or `search`), `change_detection` (`exact` text
diff, or `semantic` with an AI judge and `confidence_threshold`), a
`schedule` (`interval`, 10 minutes to 1 year, default daily) and an optional
per-monitor `webhook`. Also: `POST /monitors/{id}/run`, runs and changes
listing, `GET /monitors/limits`, `GET /monitors/credit-usage`.

- **Cost:** 1 credit per page run (baseline included); failed or skipped runs
  are free. Same price as our scrape.
- **Plan limits:** Free plan allows 10 monitors (paused ones count).
- **Page targets** capture visible text with `include_selectors` /
  `exclude_selectors` and `normalize_whitespace`. No `mainContentOnly`,
  no `maxAgeMs`, no markdown output.
- **Webhooks:** events `change.detected` and `run.completed`. Payload has the
  change record (`diff` capped at 100k chars, before/after excerpts), not the
  full page. Signed with `X-Context-Signature: t=<unix>,v1=<hex HMAC-SHA256 of
"t.body">` using a `whsec_` secret. Retries over up to 72h. Registered per
  monitor only.
- Whether monitor runs count against the scrape concurrency limit is not
  documented.

**Decision (day 2):** Pagewatch keeps its own scheduler and polling. Reasons:
monitors would take over change detection (our day-3 noise rules), webhooks
need a public HTTPS endpoint (a laptop install has none), payloads don't carry
the full page we store as a snapshot, and the free plan caps us at 10. A
"use a Context.dev monitor as the trigger" mode is a possible later addition
(see PROGRESS.md, Notes for later).
