# Security policy

## Reporting a vulnerability

Please report security issues **privately**, not in a public issue or pull
request. Use GitHub's private vulnerability reporting: on the repository's
**Security** tab, choose **Report a vulnerability**.

Please include:

- what an attacker can do, and what they need first (an admin session, a
  webhook URL they control, a page they control that a watch fetches, and so on);
- steps to reproduce, ideally against a local `docker compose` setup;
- the commit you tested.

This is a single-maintainer project. I'll acknowledge reports within a few
days and keep you updated until a fix ships. With your permission, I'll credit
you in the fix.

## Supported versions

Only the latest `main` gets security fixes.

## Scope

In scope: Pagewatch's own code. Areas of particular interest:

- **SSRF:** watch and webhook URLs pass `src/security/url-safety.ts`, which
  pins DNS and re-checks redirects.
- **Auth:** the admin session, CSRF protection and login rate limiting
  (`src/api/auth.ts`).
- **Webhook signing** and replay protection (`docs/webhooks.md`).
- **ReDoS:** user ignore patterns run in a worker thread with a time limit.
- **XSS:** crawled page content in the dashboard.
- **Secrets at rest:** webhook secrets and Slack URLs are AES-256-GCM
  encrypted.

Out of scope:

- **Context.dev's API and infrastructure.** Please report those to
  Context.dev directly, and don't probe their systems through Pagewatch.
- Running with settings documented as development-only, such as
  `DEV_ALLOW_PRIVATE_DESTINATIONS=true`, or without `ADMIN_PASSWORD` outside
  development.
- Denial of service through volume alone.

## Self-audit (December 2026)

I reviewed Pagewatch's own code from an attacker's point of view: the
unauthenticated surface (login, `/health`, static files), the SSRF guard,
auth and CSRF, alert channels, the dashboard, ignore-pattern handling and
the local infrastructure. Four findings, all fixed on `main`:

| #   | Severity                          | Finding                                                                                                                                                                                                                                                | Fix                                                                                                                                                 |
| --- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Critical (if the host is exposed) | `docker-compose.yml` published Redis (no password), Postgres and Mailpit on every interface. Sessions live in Redis, so anyone who could reach port 6379 could write a session key and log in as admin. On Linux, Docker's published ports bypass ufw. | [`2258bb8`](https://github.com/ezekieldunyo/pagewatch/commit/2258bb8): ports bound to 127.0.0.1, Redis requires `REDIS_PASSWORD`                    |
| 2   | Medium                            | No `trustProxy`. Behind the reverse proxy that production HTTPS needs, every visitor had the proxy's IP and shared one login limit (5/min), so one attacker could keep the admin locked out.                                                           | [`4e8f3e8`](https://github.com/ezekieldunyo/pagewatch/commit/4e8f3e8): `TRUST_PROXY` (proxy addresses only; `true` and hop counts refused)          |
| 3   | Medium                            | Sessions (7 days) weren't tied to the password, so changing `ADMIN_PASSWORD` didn't lock out a stolen cookie.                                                                                                                                          | [`6ec1c42`](https://github.com/ezekieldunyo/pagewatch/commit/6ec1c42): each session stores a scrypt fingerprint of the password; others are refused |
| 4   | Low to medium                     | Change summaries come from the watched page. Slack and mail clients auto-link URLs, so whoever controls a watched page could put a phishing link into an alert from your own bot. (`<!channel>` and `<url\|label>` were already escaped.)              | [`fa4ae36`](https://github.com/ezekieldunyo/pagewatch/commit/fa4ae36): URLs in Slack and email summaries are defanged (`hxxps://evil[.]example`)    |

Smaller hardening from the same review:

- `GET /health` showed the daily credit budget and usage to anyone; now only
  to a logged-in admin. [`3a2b40e`](https://github.com/ezekieldunyo/pagewatch/commit/3a2b40e)
- A huge watched page was stored whole; pages over 2 MiB of Markdown now fail
  the check instead. [`3dace60`](https://github.com/ezekieldunyo/pagewatch/commit/3dace60)
- Mailpit was `latest`; it's pinned by tag and digest, and a test guards the
  compose file. [`0e5a45e`](https://github.com/ezekieldunyo/pagewatch/commit/0e5a45e)
- Dependabot flagged esbuild ≤0.24.2 (GHSA-67mh-4wv8-2f99) via drizzle-kit
  (dev only); overridden to 0.25. [`5588198`](https://github.com/ezekieldunyo/pagewatch/commit/5588198)

What held up: the SSRF guard (public-unicast allowlist, every DNS answer
checked, connections pinned to checked IPs, no webhook redirects), constant-time
password checks, hashed 256-bit session tokens, CSRF via a custom header with
no CORS, strict CSP with no HTML rendering of page content, the ReDoS sandbox,
email header and HTML escaping, and parameterized SQL throughout.
