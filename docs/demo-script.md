# 60-second demo script

One take, demo mode: no Context.dev key and no credits needed. Every click
below was walked through on a local instance before this was written.

## Before you record (5 minutes, off camera)

1. **Fresh demo data.** In a terminal in the repo:

   ```powershell
   pnpm install
   pnpm demo
   ```

   Note the `ADMIN_PASSWORD` it prints, then stop the server with Ctrl+C.

2. **Let alerts reach a local receiver.** In `.env`, set
   `DEV_ALLOW_PRIVATE_DESTINATIONS=true` (dev only), then start the server
   again:

   ```powershell
   pnpm start
   ```

3. **Browser.** Open <http://localhost:3000>, sign in, and make the window
   about 1280×800. Zoom to 110% so text reads well in the video.

4. **Webhook destination.** Go to **Alerts**, keep **Webhook** selected,
   enter `http://localhost:4000/hook` and click **Add destination**. Click
   **Copy** on the signing secret, then **Done**.

5. **Receiver.** In a second terminal, placed so it's visible next to the
   browser:

   ```powershell
   $env:WEBHOOK_SECRET = '<paste the secret>'; pnpm webhook-receiver
   ```

   (macOS/Linux: `WEBHOOK_SECRET='<secret>' pnpm webhook-receiver`.) It prints
   `webhook receiver listening on http://localhost:4000/`. Clear the terminal
   so the delivery line will be the only thing in it.

6. **Start on the Watches page**, scrolled to the top.

## The take

| Time   | On screen                                                                                                                                                                                                                                          | Say (roughly)                                                                                                                                                                                                       |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–5s   | Watches page, 4 demo watches.                                                                                                                                                                                                                      | "Web pages change constantly, and most of it is noise: timestamps, counters, rotating ads. Pagewatch only alerts on changes that matter."                                                                           |
| 5–20s  | Click **Add watch**. Type `http://169.254.169.254/latest/meta-data`, press Enter: the form shows _"Private network addresses aren't allowed."_ Replace it with `https://docs.python.org/3/library/json.html`, click **Add watch**.                 | "Add a page to watch. Internal addresses are refused, so nobody can point it at your cloud metadata. A real page goes straight in."                                                                                 |
| 20–40s | Click **Acme pricing**, then the change whose summary is _"1 section changed: Plans"_ from about 2 days ago. The diff shows Pro `$29/month` → `$35/month`. Tick **Show suppressed noise (2)**: two greyed "Today's deal" blocks appear. Untick it. | "Here's a change: Pro went from 29 to 35 dollars. The deal-of-the-day banner also changed, but it changes on every check, so it's shown as suppressed noise instead of alerting you."                               |
| 40–50s | Click **Alerts**, then **Send test** on the `http://localhost:4000/...` webhook row. The page shows _"Test delivered (HTTP 204)."_ and the receiver terminal prints `… OK: test`.                                                                  | "Alerts go out as signed webhooks, Slack or email. The receiver checks the HMAC signature and timestamp before it accepts one."                                                                                     |
| 50–60s | Open `docs/REPORT.md` on GitHub at section 3.4 (the v1/v2 table), then the repo page.                                                                                                                                                              | "I measured it on real pages: my first noise rules were right on only 46% of alerts, and after fixing the four causes, fresh snapshots gave zero false alerts. Built on Context.dev. Code and report: [repo link]." |

## Notes

- The receiver's line looks like
  `2026-12-08T02:34:44.752Z e8489a0… OK: test`: timestamp, the
  `Pagewatch-Delivery-Id`, and the result of the signature check.
- **Send test** delivers immediately; no worker process is needed for the
  demo. Don't start `pnpm worker` while recording: the python.org watch you
  added is a real page, and with a key set it would spend a credit.
- The "zero false alerts" claim is from 19 noise pairs on new snapshots of
  the same pages (REPORT.md 3.4 and 3.6). If you want the safest line, say
  "zero false alerts on a small held-out set".
- After recording, delete the python.org watch and the test destination, and
  set `DEV_ALLOW_PRIVATE_DESTINATIONS=false` again.
- For the README GIF, record 20–40s again without voice and save it as
  `docs/img/demo.gif`.
