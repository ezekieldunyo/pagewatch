/**
 * Encryption at rest for credentials we must be able to read back (webhook
 * signing secrets, Slack incoming-webhook URLs). AES-256-GCM with a key from
 * SECRETS_ENCRYPTION_KEY.
 *
 * Sealed format: `enc:v1:` + base64url(iv[12] || tag[16] || ciphertext).
 *
 * Every value is sealed with a `context` string (e.g. `destination:<id>:secret`)
 * passed as GCM additional data. It isn't stored, but opening with a different
 * context fails, so a sealed value copied into another row or column won't
 * decrypt there.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const KEY_BYTES = 32;

/** Exactly 32 bytes in standard base64: 43 characters and one `=`. */
const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

export class SecretBoxError extends Error {
  override name = 'SecretBoxError';
}

/** Parse SECRETS_ENCRYPTION_KEY. Returns null if it isn't 32 bytes of base64. */
export function parseKey(value: string): Buffer | null {
  if (!KEY_PATTERN.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === KEY_BYTES ? key : null;
}

/** A new random key, in the format SECRETS_ENCRYPTION_KEY expects. */
export function generateKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}

export class SecretBox {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== KEY_BYTES) {
      throw new SecretBoxError(`Encryption key must be ${KEY_BYTES} bytes`);
    }
    this.#key = Buffer.from(key);
  }

  static fromBase64(value: string): SecretBox {
    const key = parseKey(value);
    if (!key) throw new SecretBoxError('Encryption key must be 32 bytes, base64-encoded');
    return new SecretBox(key);
  }

  static isSealed(value: string): boolean {
    return value.startsWith(PREFIX);
  }

  seal(plaintext: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + Buffer.concat([iv, tag, ciphertext]).toString('base64url');
  }

  /** Throws SecretBoxError if the value isn't sealed, was tampered with, or uses another key or context. */
  open(sealed: string, context: string): string {
    if (!SecretBox.isSealed(sealed)) throw new SecretBoxError('Value is not encrypted');
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    if (raw.length < IV_BYTES + TAG_BYTES) throw new SecretBoxError('Encrypted value is truncated');
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      // Don't leak OpenSSL details; the cause is always "wrong key, context or bytes".
      throw new SecretBoxError(
        'Could not decrypt value (wrong SECRETS_ENCRYPTION_KEY, or the data was changed)',
      );
    }
  }
}
