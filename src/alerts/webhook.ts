/** Signed JSON webhooks, sent through the SSRF-safe fetch. */
import type { Destination } from '../db/schema.js';
import { safeFetch, UnsafeUrlError, type UrlSafetyOptions } from '../security/url-safety.js';
import { parseStored } from './destinations.js';
import {
  resultForStatus,
  truncateError,
  type AlertMessage,
  type Channel,
  type SendResult,
} from './message.js';
import { sign } from './signing.js';

export const WEBHOOK_TIMEOUT_MS = 10_000;
/** We never read the response body, so don't download much of it. */
const MAX_RESPONSE_BYTES = 64 * 1024;
const USER_AGENT = 'Pagewatch-Webhook/1';

export type WebhookChannelOptions = {
  urlSafety?: UrlSafetyOptions;
  timeoutMs?: number;
  now?: () => Date;
};

/** What a webhook request looks like on the wire (exported for tests and docs). */
export function buildWebhookRequest(secret: string, message: AlertMessage, now: Date) {
  const body = JSON.stringify(message);
  const timestamp = Math.floor(now.getTime() / 1000);
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      'pagewatch-event': message.event,
      'pagewatch-delivery-id': message.id,
      'pagewatch-timestamp': String(timestamp),
      'pagewatch-signature': sign(secret, timestamp, body),
    },
  };
}

export class WebhookChannel implements Channel {
  constructor(private readonly opts: WebhookChannelOptions = {}) {}

  async send(destination: Destination, message: AlertMessage): Promise<SendResult> {
    const parsed = parseStored(destination);
    if (parsed.type !== 'webhook' || !destination.secret) {
      return { ok: false, error: 'Destination is not a webhook with a secret', retry: 'no' };
    }
    const req = buildWebhookRequest(destination.secret, message, this.opts.now?.() ?? new Date());
    return postJson(parsed.config.url, req.body, req.headers, {
      ...this.opts.urlSafety,
      timeoutMs: this.opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
    });
  }
}

/**
 * POST through safeFetch and classify the outcome. Redirects are not
 * followed: a webhook URL should point at the receiver itself.
 * Never returns the response body.
 */
export async function postJson(
  url: string,
  body: string,
  headers: Record<string, string>,
  opts: UrlSafetyOptions & { timeoutMs: number },
): Promise<SendResult> {
  try {
    const res = await safeFetch(
      url,
      { method: 'POST', body, headers },
      { ...opts, maxRedirects: 0, maxBytes: MAX_RESPONSE_BYTES },
    );
    return resultForStatus(res.status);
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      switch (err.reason) {
        case 'dns_failure':
          return { ok: false, error: truncateError(err.message), retry: 'yes' };
        case 'too_many_redirects':
          return {
            ok: false,
            error: 'Receiver redirected; redirects are not followed',
            retry: 'once',
          };
        case 'response_too_large':
          // We cap the body we read, so the status is unknown here. Retry once.
          return { ok: false, error: 'Response body too large', retry: 'once' };
        default:
          // private_address, bad_port, ...: refuse, and don't keep trying.
          return { ok: false, error: truncateError(`Unsafe URL: ${err.message}`), retry: 'no' };
      }
    }
    const e = err as Error & { cause?: { code?: string } };
    const detail = e.name === 'TimeoutError' ? 'Timed out' : `${e.name}: ${e.message}`;
    const code = e.cause?.code ? ` (${e.cause.code})` : '';
    return { ok: false, error: truncateError(`${detail}${code}`), retry: 'yes' };
  }
}
