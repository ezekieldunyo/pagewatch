/**
 * Email alerts over SMTP (nodemailer). In development, docker-compose runs
 * Mailpit: SMTP on :1025, web UI on http://localhost:8025.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import type { Destination } from '../db/schema.js';
import { defangUrls } from './defang.js';
import { parseStored } from './destinations.js';
import { truncateError, type AlertMessage, type Channel, type SendResult } from './message.js';

/** The part of a nodemailer transport we use, so tests can pass a fake. */
export type MailTransport = Pick<Transporter, 'sendMail'>;

export function createSmtpTransport(smtpUrl: string): Transporter {
  return nodemailer.createTransport({
    url: smtpUrl,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/** Escape text for HTML. Page summaries and labels are untrusted. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** No CR/LF in a header value: a label must not be able to add headers. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export function emailContent(message: AlertMessage): {
  subject: string;
  text: string;
  html: string;
} {
  if (message.event === 'test') {
    const text = 'This is a test alert from Pagewatch. This destination works.';
    return { subject: '[Pagewatch] Test alert', text, html: `<p>${escapeHtml(text)}</p>` };
  }
  const { watch, change } = message;
  const name = oneLine(watch.label ?? new URL(watch.url).hostname);
  const subject = oneLine(`[Pagewatch] ${name} changed`).slice(0, 200);
  // Page text: mail clients auto-link URLs in both parts, so break them up.
  const summary = defangUrls(change.summary);
  const text = [
    `${name} changed.`,
    '',
    summary,
    '',
    `Page: ${watch.url}`,
    `Diff: ${change.diffUrl}`,
    `Detected: ${change.detectedAt}`,
    '',
    `Delivery ${message.id}`,
  ].join('\n');
  const html = [
    `<p><strong><a href="${escapeHtml(watch.url)}">${escapeHtml(name)}</a></strong> changed.</p>`,
    `<p>${escapeHtml(summary)}</p>`,
    `<p><a href="${escapeHtml(change.diffUrl)}">View the diff</a></p>`,
    `<p style="color:#666;font-size:12px">Detected ${escapeHtml(change.detectedAt)} · delivery ${escapeHtml(message.id)}</p>`,
  ].join('\n');
  return { subject, text, html };
}

/**
 * Classify an SMTP failure. 4xx replies and connection problems are
 * temporary; 5xx replies (bad recipient, rejected) are probably permanent.
 */
export function resultForSmtpError(err: unknown): SendResult {
  const e = err as { responseCode?: number; code?: string; message?: string };
  const error = truncateError(
    `SMTP ${e.responseCode ?? e.code ?? 'error'}: ${String(e.message ?? err)}`,
  );
  if (typeof e.responseCode === 'number' && e.responseCode >= 500) {
    return { ok: false, status: e.responseCode, error, retry: 'once' };
  }
  return { ok: false, status: e.responseCode, error, retry: 'yes' };
}

export class EmailChannel implements Channel {
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
  ) {}

  async send(destination: Destination, message: AlertMessage): Promise<SendResult> {
    const parsed = parseStored(destination);
    if (parsed.type !== 'email') {
      return { ok: false, error: 'Destination is not an email destination', retry: 'no' };
    }
    const content = emailContent(message);
    try {
      await this.transport.sendMail({
        from: this.from,
        to: parsed.config.to,
        ...content,
        headers: { 'Pagewatch-Delivery-Id': message.id },
      });
      return { ok: true };
    } catch (err) {
      return resultForSmtpError(err);
    }
  }
}
