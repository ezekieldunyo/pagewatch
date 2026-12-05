# Webhooks

When Pagewatch detects a meaningful change on a watched page, it sends a
`POST` with a JSON body to every webhook destination for that watch.

## The request

```http
POST /your/endpoint HTTP/1.1
Content-Type: application/json
User-Agent: Pagewatch-Webhook/1
Pagewatch-Event: page.changed
Pagewatch-Delivery-Id: 6f1c0a52-3d0e-4c1e-9f57-1b2f8a9d4e10
Pagewatch-Timestamp: 1796385600
Pagewatch-Signature: v1=925e446ccbf7d68b8d1b7f17e0df57a36213f1efb3129ec44f9960e3b6d45f3a

{
  "event": "page.changed",
  "id": "6f1c0a52-3d0e-4c1e-9f57-1b2f8a9d4e10",
  "watch": { "id": "…", "url": "https://example.com/pricing", "label": "Pricing" },
  "change": {
    "id": "…",
    "summary": "1 section changed: Starter",
    "detectedAt": "2026-12-04T12:00:00.000Z",
    "diffUrl": "http://localhost:3000/changes/…"
  }
}
```

`POST /api/destinations/:id/test` (or "Send test" in the dashboard) sends `"event": "test"` with `watch` and `change`
set to `null`.

## Verifying a request

Every request is signed with the destination's secret (`whsec_…`, shown
**once**, when you create the destination):

```
Pagewatch-Signature: v1=<hex HMAC-SHA256(secret, "<Pagewatch-Timestamp>.<raw body>")>
```

To verify:

1. Read the **raw** body. Don't parse and re-serialize the JSON first: any
   change in whitespace or key order breaks the signature.
2. Reject the request if `Pagewatch-Timestamp` is more than 5 minutes away
   from your clock. The timestamp is part of what is signed, so this stops
   someone from replaying a request they captured earlier.
3. Compute `v1=` + hex HMAC-SHA256 of `timestamp + "." + body` and compare it
   to the header with a **constant-time** comparison. A normal `===` leaks,
   through timing, how many leading characters matched.
4. The header may hold several space-separated signatures; accept the request
   if any one matches.

Node (no dependencies):

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyPagewatch(
  secret: string,
  rawBody: string,
  timestamp: string | undefined,
  signature: string | undefined,
  toleranceSeconds = 300,
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false;
  const expected = Buffer.from(
    'v1=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'),
  );
  return signature.split(' ').some((candidate) => {
    const got = Buffer.from(candidate);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}
```

With Express, get the raw body with `express.raw({ type: 'application/json' })`
and pass `req.body.toString('utf8')`. With Fastify, register a content-type
parser that keeps the string.

You can check your code against this test vector:

| Input     | Value                                                                 |
| --------- | --------------------------------------------------------------------- |
| secret    | `whsec_test_secret`                                                   |
| timestamp | `1796385600`                                                          |
| body      | `{"event":"test","id":"d1"}`                                          |
| signature | `v1=925e446ccbf7d68b8d1b7f17e0df57a36213f1efb3129ec44f9960e3b6d45f3a` |

[`scripts/webhook-receiver.ts`](../scripts/webhook-receiver.ts) is a complete
receiver you can run locally (`WEBHOOK_SECRET=… pnpm webhook-receiver`).

## Delivery guarantees

Delivery is **at-least-once with idempotency keys**, not exactly-once. Exactly-once
isn't possible over HTTP without the receiver's help, so Pagewatch gives you
the key and you do the deduplication.

- **`Pagewatch-Delivery-Id` is the idempotency key.** Each (change,
  destination) pair is one delivery with one ID, kept across retries. If a
  Pagewatch worker dies after your server received a request but before
  Pagewatch recorded the answer, the same delivery is sent again. Store the IDs
  you've processed and answer `2xx` to repeats without acting on them.
- **Respond quickly.** Pagewatch waits 10 seconds, then counts the attempt as
  failed. Queue slow work on your side and answer `2xx` right away.
- **Retries.** `2xx` is success. On `5xx`, `408`, `429`, network errors and
  timeouts, Pagewatch retries 7 more times, after about 1 min, 5 min, 30 min,
  1 h, 3 h, 6 h and 12 h (±20% jitter), so roughly 23 hours in all. Any other
  `4xx` is retried once, then given up. Redirects are not followed.
- After the last attempt the delivery is marked `failed`. List those with
  `GET /api/deliveries?status=failed` (or the Alerts page) and send one again with
  `POST /api/deliveries/:id/retry` (the Retry button).

## What Pagewatch will not call

Your webhook URL is fetched by the Pagewatch server, so it goes through the
SSRF guard in `src/security/url-safety.ts`, both when you create the
destination and again on every send (DNS can change in between). It must be
`http(s)` on port 80 or 443 and must resolve only to public addresses: no
`localhost`, private ranges, link-local or cloud metadata addresses. The
socket connects to the exact address that was checked.

For local development only, `DEV_ALLOW_PRIVATE_DESTINATIONS=true` lifts the
address and port checks so a receiver on `localhost:4000` works. Never set it
on a server other people can reach.
