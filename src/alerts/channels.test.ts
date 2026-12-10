import nodemailer from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import type { Destination } from '../db/schema.js';
import { EmailChannel, emailContent, resultForSmtpError } from './email.js';
import type { AlertMessage } from './message.js';
import { escapeMrkdwn, SlackChannel, slackPayload } from './slack.js';

const destination = (type: Destination['type'], config: unknown): Destination => ({
  id: 'dest-1',
  watchId: null,
  type,
  config,
  secret: null,
  active: true,
  createdAt: new Date(),
});

const message: AlertMessage = {
  event: 'page.changed',
  id: 'delivery-1',
  watch: { id: 'w1', url: 'https://example.com/pricing', label: 'Acme | Pricing' },
  change: {
    id: 'c1',
    summary: '1 section changed: <!channel> & <https://evil.example|click me>',
    detectedAt: '2026-12-04T12:00:00.000Z',
    diffUrl: 'http://localhost:3000/changes/c1',
  },
};
const testMessage: AlertMessage = { event: 'test', id: 't1', watch: null, change: null };

describe('Slack', () => {
  const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/XXXX';

  it('escapes page text so it cannot ping channels or add links', () => {
    expect(escapeMrkdwn('<!channel> & <a|b>')).toBe('&lt;!channel&gt; &amp; &lt;a|b&gt;');
    const json = JSON.stringify(slackPayload(message));
    expect(json).not.toContain('<!channel>');
    expect(json).not.toContain('<https://evil.example');
    expect(json).toContain('&lt;!channel&gt;');
    // The label can't break out of the <url|label> link either.
    expect(json).toContain('<https://example.com/pricing|Acme ¦ Pricing>');
  });

  it('breaks up URLs in the page-derived summary so Slack does not link them', () => {
    const phishing = {
      ...message,
      change: { ...message.change!, summary: 'Plans moved: review at https://evil.example/login' },
    } as AlertMessage;
    const json = JSON.stringify(slackPayload(phishing));
    expect(json).not.toContain('https://evil.example');
    expect(json).toContain('hxxps://evil[.]example/login');
    // Our own links stay real: the watched URL and the diff button.
    expect(json).toContain('<https://example.com/pricing|');
    expect(json).toContain('"url":"http://localhost:3000/changes/c1"');
  });

  it('sends a Block Kit message with the summary and a diff button', async () => {
    const post = vi.fn(async () => ({ ok: true as const, status: 200 }));
    const result = await new SlackChannel({ post }).send(
      destination('slack', { url: SLACK_URL }),
      message,
    );
    expect(result).toEqual({ ok: true, status: 200 });
    expect(post).toHaveBeenCalledOnce();
    const [url, body] = post.mock.calls[0] as unknown as [string, string];
    expect(url).toBe(SLACK_URL);
    const payload = JSON.parse(body);
    expect(payload.text).toContain('changed');
    expect(payload.blocks.find((b: { type: string }) => b.type === 'actions')).toMatchObject({
      elements: [{ type: 'button', url: 'http://localhost:3000/changes/c1' }],
    });
  });

  it('refuses a stored URL that is not on hooks.slack.com, without sending', async () => {
    const post = vi.fn();
    for (const url of ['https://evil.example/services/x', 'http://hooks.slack.com/services/x']) {
      await expect(
        new SlackChannel({ post }).send(destination('slack', { url }), message),
      ).rejects.toThrow();
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('has a test message', () => {
    expect(slackPayload(testMessage).text).toMatch(/test alert/);
  });
});

describe('email', () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });

  it('sends a text and HTML email with the delivery ID header', async () => {
    const sendMail = vi.spyOn(transport, 'sendMail');
    const channel = new EmailChannel(transport, 'Pagewatch <pw@localhost>');
    const result = await channel.send(destination('email', { to: 'me@example.com' }), message);
    expect(result).toEqual({ ok: true });
    const info = (await sendMail.mock.results[0]!.value) as { message: string };
    const sent = JSON.parse(info.message);
    expect(sent.to).toEqual([{ address: 'me@example.com', name: '' }]);
    expect(sent.subject).toBe('[Pagewatch] Acme | Pricing changed');
    expect(sent.headers['Pagewatch-Delivery-Id']).toBe('delivery-1');
    expect(sent.text).toContain('http://localhost:3000/changes/c1');
  });

  it('escapes page text in the HTML and keeps the subject on one line', () => {
    const evil: AlertMessage = {
      ...message,
      watch: { ...message.watch!, label: 'Shop\r\nBcc: victim@example.com' },
      change: { ...message.change!, summary: '<script>alert(1)</script>' },
    } as AlertMessage;
    const { subject, html } = emailContent(evil);
    expect(subject).not.toMatch(/[\r\n]/);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('breaks up URLs in the summary in both the text and HTML parts', () => {
    const phishing = {
      ...message,
      change: { ...message.change!, summary: 'Log in at www.evil.com to keep your plan' },
    } as AlertMessage;
    const { text, html } = emailContent(phishing);
    for (const part of [text, html]) {
      expect(part).not.toContain('www.evil.com');
      expect(part).toContain('www[.]evil[.]com');
      expect(part).toContain('http://localhost:3000/changes/c1');
    }
  });

  it('retries temporary SMTP failures, gives 5xx replies one more try', () => {
    expect(resultForSmtpError({ code: 'ECONNREFUSED', message: 'connect failed' })).toMatchObject({
      ok: false,
      retry: 'yes',
    });
    expect(resultForSmtpError({ responseCode: 451, message: 'try later' })).toMatchObject({
      retry: 'yes',
      status: 451,
    });
    expect(resultForSmtpError({ responseCode: 550, message: 'no such user' })).toMatchObject({
      retry: 'once',
      status: 550,
    });
  });

  it('reports a transport failure instead of throwing', async () => {
    const failing = { sendMail: vi.fn(async () => Promise.reject({ responseCode: 421 })) };
    const result = await new EmailChannel(failing, 'pw@localhost').send(
      destination('email', { to: 'me@example.com' }),
      testMessage,
    );
    expect(result).toMatchObject({ ok: false, retry: 'yes', status: 421 });
  });
});
