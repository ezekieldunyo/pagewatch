/**
 * A tiny webhook receiver for trying Pagewatch alerts locally.
 *
 *   WEBHOOK_SECRET=whsec_... pnpm webhook-receiver        # listens on :4000
 *
 * It verifies each request's signature and timestamp, deduplicates on
 * Pagewatch-Delivery-Id, and prints what arrived. Standalone on purpose (only
 * node: imports), so it doubles as a reference for writing your own receiver.
 *
 * Env:
 *   WEBHOOK_SECRET     the secret shown when the destination was created (required)
 *   RECEIVER_PORT      port to listen on (default 4000)
 *   RECEIVER_DELAY_MS  wait this long before answering (to test retries/crashes)
 *   RECEIVER_LOG       append one JSON line per request to this file
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const secret = process.env.WEBHOOK_SECRET;
if (!secret) {
  console.error('Set WEBHOOK_SECRET to the secret shown when you created the destination.');
  process.exit(1);
}
const port = Number(process.env.RECEIVER_PORT ?? 4000);
const delayMs = Number(process.env.RECEIVER_DELAY_MS ?? 0);
const logFile = process.env.RECEIVER_LOG;
const TOLERANCE_SECONDS = 5 * 60;

/** Delivery IDs already processed. Use a database table in a real receiver. */
const seen = new Set<string>();

function verifySignature(body: string, timestamp: string, header: string): string | null {
  if (!/^\d+$/.test(timestamp)) return 'bad timestamp';
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (age > TOLERANCE_SECONDS) return 'timestamp too old (possible replay)';
  const expected = Buffer.from(
    'v1=' + createHmac('sha256', secret!).update(`${timestamp}.${body}`).digest('hex'),
  );
  const ok = header.split(' ').some((sig) => {
    const got = Buffer.from(sig);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  return ok ? null : 'signature mismatch';
}

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const id = String(req.headers['pagewatch-delivery-id'] ?? '');
    const problem = verifySignature(
      body,
      String(req.headers['pagewatch-timestamp'] ?? ''),
      String(req.headers['pagewatch-signature'] ?? ''),
    );
    const duplicate = !problem && seen.has(id);
    const verdict = problem ? `REJECTED (${problem})` : duplicate ? 'duplicate, ignored' : 'OK';
    if (logFile) {
      appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), id, verdict }) + '\n');
    }

    setTimeout(() => {
      if (problem) {
        console.log(`${new Date().toISOString()} ${id || '(no id)'} ${verdict}`);
        res.writeHead(401).end();
        return;
      }
      if (!duplicate) {
        seen.add(id);
        const event = JSON.parse(body) as {
          event: string;
          watch: { url: string } | null;
          change: { summary: string; diffUrl: string } | null;
        };
        console.log(
          `${new Date().toISOString()} ${id} ${verdict}: ${event.event}` +
            (event.change
              ? ` ${event.watch!.url}: ${event.change.summary} (${event.change.diffUrl})`
              : ''),
        );
      } else {
        console.log(`${new Date().toISOString()} ${id} ${verdict}`);
      }
      // Answer 2xx for duplicates too, or Pagewatch will keep retrying.
      res.writeHead(204).end();
    }, delayMs);
  });
});

server.listen(port, () => console.log(`webhook receiver listening on http://localhost:${port}/`));
