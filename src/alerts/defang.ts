/**
 * Break up URLs in page-derived text before it goes into a human-read alert.
 *
 * A change summary is text from the watched page. Slack and most mail clients
 * turn anything URL-shaped into a clickable link, so whoever controls a
 * watched page could put "review at https://evil.example/login" into an alert
 * that arrives from your own trusted bot. Escaping `<>&` (see slack.ts) stops
 * mrkdwn tricks but not this auto-linking.
 *
 * So, in the usual "defang" style:
 *   https://evil.example/login  ->  hxxps://evil[.]example/login
 *   www.evil.com, evil.com      ->  www[.]evil[.]com, evil[.]com
 *   support@evil.com            ->  support@evil[.]com
 *
 * Bare names are only broken up when they end in a common TLD, so text like
 * "Node.js" or "v2.1" is left alone. The dashboard diff still shows the real
 * text; only Slack and email alerts are defanged (webhooks carry raw data for
 * machines).
 */

/** TLDs that chat and mail clients reliably auto-link without a scheme. */
const LINKIFIED_TLDS = new Set([
  'com', 'net', 'org', 'io', 'co', 'dev', 'app', 'ai', 'xyz', 'info', 'biz',
  'me', 'ly', 'gg', 'sh', 'site', 'online', 'top', 'club', 'shop', 'store',
  'link', 'click', 'live', 'page', 'zip', 'mov', 'us', 'uk', 'eu', 'de', 'fr',
  'ru', 'cn', 'tk', 'ml', 'ga', 'cf', 'gq', 'example',
]); // prettier-ignore

/** An optional scheme, then a dotted hostname whose last label is letters. */
const HOST_LIKE =
  /\b((?:https?|ftp):\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,24}))(?![a-z0-9-])/gi;

/** Any scheme, including ones before an IP address (http://203.0.113.5/). */
const SCHEME = /\b(h)tt(ps?:\/\/)|\b(f)t(p:\/\/)/gi;

export function defangUrls(text: string): string {
  const hostsDone = text.replace(
    HOST_LIKE,
    (match, scheme: string | undefined, host: string, tld: string) => {
      const linkable =
        scheme !== undefined ||
        host.toLowerCase().startsWith('www.') ||
        LINKIFIED_TLDS.has(tld.toLowerCase());
      if (!linkable) return match;
      return `${scheme ?? ''}${host.replace(/\./g, '[.]')}`;
    },
  );
  // hxxp:// and fxp:// are not schemes any client links.
  return hostsDone.replace(SCHEME, (_m, h?: string, ps?: string, f?: string, p?: string) =>
    h !== undefined ? `${h}xx${ps}` : `${f}x${p}`,
  );
}
