/**
 * Slack incoming webhooks. The URL is stored in the destination config, must
 * be on hooks.slack.com, and is sent through safeFetch like any webhook.
 */
import type { Destination } from '../db/schema.js';
import type { UrlSafetyOptions } from '../security/url-safety.js';
import { defangUrls } from './defang.js';
import { parseStored, SLACK_HOST } from './destinations.js';
import type { AlertMessage, Channel, SendResult } from './message.js';
import { postJson, WEBHOOK_TIMEOUT_MS } from './webhook.js';

/**
 * Escape text for Slack mrkdwn. Summaries and labels come from watched pages
 * and users, so without this a page could inject `<!channel>` pings or
 * `<https://evil|links>` into the alert.
 */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A `<url|label>` link with both parts made safe. */
function link(url: string, label: string): string {
  return `<${url.replace(/[<>|]/g, (c) => encodeURIComponent(c))}|${escapeMrkdwn(label).replace(/\|/g, '¦')}>`;
}

/** Block Kit payload for an alert. */
export function slackPayload(message: AlertMessage) {
  if (message.event === 'test') {
    return {
      text: 'Pagewatch test alert: this destination works.',
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: ':white_check_mark: *Pagewatch test alert.* This destination works.',
          },
        },
      ],
    };
  }
  const { watch, change } = message;
  const name = watch.label ?? new URL(watch.url).hostname;
  // Page text: escaped so it can't add mrkdwn, defanged so Slack doesn't auto-link it.
  const summary = defangUrls(change.summary);
  return {
    // Fallback for notifications and clients without Block Kit. Also parsed as mrkdwn.
    text: escapeMrkdwn(`${name} changed: ${summary}`),
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${link(watch.url, name)}* changed` },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: escapeMrkdwn(summary) },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'View diff' },
            url: change.diffUrl,
          },
        ],
      },
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: `Detected ${change.detectedAt} · delivery ${message.id}` },
        ],
      },
    ],
  };
}

export type SlackChannelOptions = {
  urlSafety?: UrlSafetyOptions;
  timeoutMs?: number;
  /** Swappable for tests (real Slack is HTTPS on a public host). */
  post?: typeof postJson;
};

export class SlackChannel implements Channel {
  constructor(private readonly opts: SlackChannelOptions = {}) {}

  async send(destination: Destination, message: AlertMessage): Promise<SendResult> {
    const parsed = parseStored(destination);
    if (parsed.type !== 'slack') {
      return { ok: false, error: 'Destination is not a Slack destination', retry: 'no' };
    }
    // parseStored already checks the host; check again right before sending.
    if (new URL(parsed.config.url).hostname !== SLACK_HOST) {
      return { ok: false, error: `Slack URLs must be on ${SLACK_HOST}`, retry: 'no' };
    }
    const post = this.opts.post ?? postJson;
    return post(
      parsed.config.url,
      JSON.stringify(slackPayload(message)),
      { 'content-type': 'application/json' },
      { ...this.opts.urlSafety, timeoutMs: this.opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS },
    );
  }
}
