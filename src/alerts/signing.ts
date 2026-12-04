/**
 * Webhook signatures.
 *
 *   Pagewatch-Timestamp: <unix seconds>
 *   Pagewatch-Signature: v1=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
 *
 * The key is the destination's secret. Signing the timestamp with the body
 * lets receivers reject replays of an old, captured request. See
 * docs/webhooks.md for the receiver side.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_VERSION = 'v1';
/** Receivers should reject requests whose timestamp is further off than this. */
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

/** A new signing secret: `whsec_` + 32 random bytes, base64url. */
export function generateSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

/** `v1=<hex>` for the given timestamp (unix seconds) and raw body. */
export function sign(secret: string, timestamp: number, body: string): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return `${SIGNATURE_VERSION}=${mac}`;
}

export type VerifyInput = {
  secret: string;
  /** The raw request body, exactly as received (before JSON parsing). */
  body: string;
  /** Pagewatch-Timestamp header. */
  timestamp: string | undefined;
  /** Pagewatch-Signature header. May hold several space-separated signatures. */
  signature: string | undefined;
  toleranceSeconds?: number;
  now?: Date;
};

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'missing_headers' | 'bad_timestamp' | 'too_old' | 'bad_signature' };

/** Reference verifier, used by tests and scripts/webhook-receiver.ts. */
export function verify(input: VerifyInput): VerifyResult {
  const { secret, body, timestamp, signature } = input;
  if (!timestamp || !signature) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  const ts = Number(timestamp);
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(now - ts) > (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { ok: false, reason: 'too_old' };
  }
  const expected = Buffer.from(sign(secret, ts, body));
  // Several signatures are allowed, so a secret can be rotated without downtime.
  const match = signature.split(' ').some((candidate) => {
    const got = Buffer.from(candidate.trim());
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  return match ? { ok: true } : { ok: false, reason: 'bad_signature' };
}
