/**
 * Destination configs, by type, and the checks that run when a destination
 * is created and again before every send.
 */
import { z } from 'zod';
import type { Destination } from '../db/schema.js';
import { assertSafeUrl, UnsafeUrlError, type UrlSafetyOptions } from '../security/url-safety.js';

const HttpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).max(2048);

/** Slack incoming webhooks only live here. Anything else is refused. */
export const SLACK_HOST = 'hooks.slack.com';

export const WebhookConfig = z.object({ url: HttpUrl }).strict();
export const SlackConfig = z
  .object({
    url: z
      .url({ protocol: /^https$/, error: 'must be an https URL' })
      .max(2048)
      .refine((u) => new URL(u).hostname === SLACK_HOST, {
        message: `must be a Slack incoming-webhook URL (https://hooks.slack.com/...)`,
      }),
  })
  .strict();
export const EmailConfig = z.object({ to: z.email().max(320) }).strict();

export type WebhookConfig = z.infer<typeof WebhookConfig>;
export type SlackConfig = z.infer<typeof SlackConfig>;
export type EmailConfig = z.infer<typeof EmailConfig>;

export const DestinationInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('webhook'), config: WebhookConfig }),
  z.object({ type: z.literal('slack'), config: SlackConfig }),
  z.object({ type: z.literal('email'), config: EmailConfig }),
]);
export type DestinationInput = z.infer<typeof DestinationInput>;

const ALL_PORTS = Array.from({ length: 65_535 }, (_, i) => i + 1);

/**
 * URL-safety options for destinations. `devAllowPrivate` (the
 * DEV_ALLOW_PRIVATE_DESTINATIONS env var) lets a local receiver on any port
 * through, for development only.
 */
export function destinationUrlSafety(devAllowPrivate: boolean): UrlSafetyOptions {
  return devAllowPrivate ? { allowPrivate: true, allowedPorts: ALL_PORTS } : {};
}

/** The URL our server will request for this destination, if any. */
export function destinationUrl(input: DestinationInput): string | null {
  return input.type === 'email' ? null : input.config.url;
}

/**
 * Parse a stored destination's config again before sending: the database is
 * not trusted to hold only valid rows (old versions, manual edits).
 */
export function parseStored(destination: Destination): DestinationInput {
  return DestinationInput.parse({ type: destination.type, config: destination.config });
}

/**
 * SSRF check for a destination's URL. Throws UnsafeUrlError. Runs at create
 * time and, through safeFetch, at every send (DNS may have changed since).
 */
export async function assertSafeDestination(
  input: DestinationInput,
  urlSafety: UrlSafetyOptions = {},
): Promise<void> {
  const url = destinationUrl(input);
  if (url === null) return;
  if (input.type === 'slack' && new URL(url).hostname !== SLACK_HOST) {
    throw new UnsafeUrlError(`Slack URLs must be on ${SLACK_HOST}`, 'blocked_hostname');
  }
  await assertSafeUrl(url, urlSafety);
}
