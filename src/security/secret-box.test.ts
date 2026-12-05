import { describe, expect, it } from 'vitest';
import { generateKey, parseKey, SecretBox, SecretBoxError } from './secret-box.js';

const box = SecretBox.fromBase64(Buffer.alloc(32, 1).toString('base64'));
const other = SecretBox.fromBase64(Buffer.alloc(32, 2).toString('base64'));

describe('SecretBox', () => {
  it('round-trips a value', () => {
    const sealed = box.seal('whsec_abc', 'ctx');
    expect(sealed).toMatch(/^enc:v1:[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('whsec_abc');
    expect(box.open(sealed, 'ctx')).toBe('whsec_abc');
  });

  it('uses a fresh IV every time', () => {
    expect(box.seal('same', 'ctx')).not.toBe(box.seal('same', 'ctx'));
  });

  it('round-trips empty and non-ASCII text', () => {
    for (const value of ['', 'héllo ✓ 日本']) {
      expect(box.open(box.seal(value, 'c'), 'c')).toBe(value);
    }
  });

  it('refuses another key, another context, tampering and plaintext', () => {
    const sealed = box.seal('secret', 'destination:1:secret');
    expect(() => other.open(sealed, 'destination:1:secret')).toThrow(SecretBoxError);
    // A sealed value copied to another row doesn't decrypt there.
    expect(() => box.open(sealed, 'destination:2:secret')).toThrow(SecretBoxError);

    const raw = Buffer.from(sealed.slice('enc:v1:'.length), 'base64url');
    raw[raw.length - 1]! ^= 1;
    expect(() => box.open(`enc:v1:${raw.toString('base64url')}`, 'destination:1:secret')).toThrow(
      SecretBoxError,
    );
    expect(() => box.open('enc:v1:AAAA', 'x')).toThrow(/truncated/);
    expect(() => box.open('whsec_plain', 'x')).toThrow(/not encrypted/);
  });

  it('only accepts 32-byte base64 keys', () => {
    expect(parseKey(generateKey())).toHaveLength(32);
    expect(parseKey(Buffer.alloc(16).toString('base64'))).toBeNull();
    expect(parseKey(Buffer.alloc(32).toString('hex'))).toBeNull();
    expect(parseKey('')).toBeNull();
    expect(() => SecretBox.fromBase64('nope')).toThrow(SecretBoxError);
    expect(() => new SecretBox(Buffer.alloc(31))).toThrow(SecretBoxError);
  });
});
