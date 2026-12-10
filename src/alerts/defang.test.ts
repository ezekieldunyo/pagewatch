import { describe, expect, it } from 'vitest';
import { defangUrls } from './defang.js';

describe('defangUrls', () => {
  it('breaks up URLs with a scheme', () => {
    expect(defangUrls('review at https://evil.example/login?next=/')).toBe(
      'review at hxxps://evil[.]example/login?next=/',
    );
    expect(defangUrls('HTTP://Evil.Example')).toBe('HxxP://Evil[.]Example');
    expect(defangUrls('get ftp://files.evil.net/x')).toBe('get fxp://files[.]evil[.]net/x');
  });

  it('breaks up the scheme of IP-address URLs', () => {
    expect(defangUrls('see http://203.0.113.5/admin')).toBe('see hxxp://203.0.113.5/admin');
  });

  it('breaks up www. names and bare names with a common TLD', () => {
    expect(defangUrls('visit www.evil.co.uk now')).toBe('visit www[.]evil[.]co[.]uk now');
    expect(defangUrls('Pricing moved to acme-pricing.com.')).toBe(
      'Pricing moved to acme-pricing[.]com.',
    );
    expect(defangUrls('mail support@evil.com')).toBe('mail support@evil[.]com');
  });

  it('leaves ordinary dotted words alone', () => {
    for (const text of [
      'Node.js 22 is supported',
      'Version 2.1.0 released',
      'e.g. the plan, i.e. Pro',
      'Price: $1.99/month',
      'See section 3.4',
    ]) {
      expect(defangUrls(text)).toBe(text);
    }
  });

  it('is idempotent', () => {
    const once = defangUrls('https://evil.example and www.a.com');
    expect(defangUrls(once)).toBe(once);
  });
});
