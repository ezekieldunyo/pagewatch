import { describe, expect, it } from 'vitest';
import { generateSecret, sign, verify } from './signing.js';

// Known vector, computed independently:
//   HMAC-SHA256(key "whsec_test_secret", '1796385600.{"event":"test","id":"d1"}')
const SECRET = 'whsec_test_secret';
const TS = 1796385600; // 2026-12-04T12:00:00Z
const BODY = '{"event":"test","id":"d1"}';
const EXPECTED = 'v1=925e446ccbf7d68b8d1b7f17e0df57a36213f1efb3129ec44f9960e3b6d45f3a';
const NOW = new Date(TS * 1000);

describe('sign', () => {
  it('matches the known vector', () => {
    expect(sign(SECRET, TS, BODY)).toBe(EXPECTED);
  });
});

describe('verify', () => {
  const base = { secret: SECRET, body: BODY, timestamp: String(TS), signature: EXPECTED, now: NOW };

  it('accepts a valid signature', () => {
    expect(verify(base)).toEqual({ ok: true });
  });

  it('accepts a request within the tolerance window', () => {
    expect(verify({ ...base, now: new Date((TS + 299) * 1000) })).toEqual({ ok: true });
  });

  it('rejects a tampered body', () => {
    expect(verify({ ...base, body: BODY.replace('d1', 'd2') })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects a changed timestamp (signature covers it)', () => {
    expect(verify({ ...base, timestamp: String(TS + 1) })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects an old timestamp, even with a valid signature (replay)', () => {
    expect(verify({ ...base, now: new Date((TS + 301) * 1000) })).toEqual({
      ok: false,
      reason: 'too_old',
    });
  });

  it('rejects a wrong secret, a missing header and a malformed timestamp', () => {
    expect(verify({ ...base, secret: 'whsec_other' }).ok).toBe(false);
    expect(verify({ ...base, signature: undefined })).toEqual({
      ok: false,
      reason: 'missing_headers',
    });
    expect(verify({ ...base, timestamp: '17e8' })).toEqual({ ok: false, reason: 'bad_timestamp' });
  });

  it('accepts any one of several signatures (secret rotation)', () => {
    expect(verify({ ...base, signature: `v1=deadbeef ${EXPECTED}` })).toEqual({ ok: true });
  });
});

describe('generateSecret', () => {
  it('makes distinct, prefixed, 256-bit secrets', () => {
    const a = generateSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(generateSecret()).not.toBe(a);
  });
});
