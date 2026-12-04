# Day 4: alerts (webhooks, Slack, email)

**Goal:** when a meaningful change is detected, every configured destination
gets exactly one alert, reliably and securely, even if it's down for a while.

Read `CLAUDE.md` and `PROGRESS.md` first.

## Tasks

### 1. Schema
- `destinations`: id, watch_id (nullable, null means all watches), type
  (`webhook` | `slack` | `email`), config (jsonb), secret (for webhook
  signing, generated server-side), active, created_at
- `deliveries`: id, change_id, destination_id, status (`pending` |
  `delivered` | `failed`), attempts, last_error, last_attempt_at,
  delivered_at, response_status. Add a **unique constraint** on
  (change_id, destination_id).
- Commit: `feat(db): destinations and deliveries`

### 2. Outbox pattern
- When a `changes` row is inserted, insert one `deliveries` row per matching
  destination **in the same database transaction**. That way an alert can't be
  lost if the process crashes between saving the change and enqueuing the alert.
- A separate BullMQ queue `deliver` picks up pending deliveries. A periodic
  sweeper re-enqueues deliveries stuck in `pending` for more than 5 minutes.
- Commit: `feat(alerts): transactional outbox`

### 3. Webhook delivery
- All requests go through `safeFetch` from day 2. A user-supplied webhook URL
  is the main SSRF risk in this app, so validate it when the destination is
  created **and** again at send time.
- JSON payload: `{ event: "page.changed", id, watch: {id, url, label},
  change: {id, summary, detectedAt, diffUrl} }`
- Headers:
  - `Pagewatch-Delivery-Id`: the delivery id, so receivers can deduplicate
    (idempotency).
  - `Pagewatch-Timestamp`
  - `Pagewatch-Signature`: `v1=` HMAC-SHA256 of `timestamp.body` using the
    destination secret
- Document how receivers verify a signature (with timestamp tolerance to
  prevent replay) in `docs/webhooks.md`, with a short Node verification
  snippet. Use constant-time comparison.
- Retries: exponential backoff with jitter. Try about 8 times over about 24
  hours, then mark the delivery `failed`. Treat 2xx as success. Retry on 5xx,
  429, network errors and timeouts. For other 4xx, give up after one retry.
- Never log the secret or full response bodies. Truncate errors to 500 chars.
- Commit: `feat(alerts): signed webhooks with retries`

### 4. Slack and email
- Slack: incoming-webhook URL stored in config, also validated through
  `safeFetch`, and restricted to the `hooks.slack.com` host. Send a Block Kit
  message with the summary and a link to the diff.
- Email: SMTP via `nodemailer` (ask first). In dev, add Mailpit to
  docker-compose so emails can be viewed locally without sending real mail.
- Commit: `feat(alerts): slack and email`

### 5. API
- `POST/GET/DELETE /destinations`. The secret is shown **once**, on creation.
- `POST /destinations/:id/test` sends a test event.
- `GET /deliveries?status=failed` and `POST /deliveries/:id/retry`

### 6. Tests
- Signature: verify a known vector, and check that a tampered body or an old
  timestamp fails.
- Exactly-once: process the same delivery job twice and assert one request.
- Retry: a fake receiver that fails twice then succeeds.
- SSRF: a destination pointing at a private IP is rejected at create and at
  send time (simulate DNS changing in between).

## Done when
- [ ] A detected change leads to exactly one signed webhook (verify with a tiny
      local receiver script in `scripts/webhook-receiver.ts`)
- [ ] Emails show up in Mailpit
- [ ] Killing the worker mid-delivery and restarting it still delivers
      exactly once
- [ ] `docs/webhooks.md` explains verification
- [ ] `pnpm test`, `pnpm lint` and `pnpm typecheck` all pass
- [ ] End-of-day routine from CLAUDE.md done
