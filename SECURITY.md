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
