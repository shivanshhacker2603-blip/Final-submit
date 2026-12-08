/**
 * Authenticated field encryption (AES-256-GCM, WebCrypto).
 *
 * Keys come from the environment, never from the database or source. Ciphertext
 * is versioned (`v1.<iv>.<ciphertext>`), so a future key or algorithm can be
 * introduced without guessing how an old value was written. Decryption tries the
 * current key first and then an optional previous key, which allows a rotation
 * window in which existing rows stay readable while new writes use the new key.
 *
 * WebCrypto (rather than `node:crypto`) keeps the same code working in Bun and
 * in the Cloudflare Worker.
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const AAD = new TextEncoder().encode('lifeline-fields-v1');

export class EncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EncryptionError';
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Accepts either 32-byte base64url/base64 or 64 hex characters. */
export function parseEncryptionKey(raw: string | undefined | null): Uint8Array | null {
  const value = raw?.trim();
  if (!value) return null;

  let bytes: Uint8Array;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    bytes = Uint8Array.from(value.match(/.{2}/g) ?? [], (pair) => Number.parseInt(pair, 16));
  } else {
    try {
      bytes = base64UrlToBytes(value);
    } catch {
      throw new EncryptionError('DATA_ENCRYPTION_KEY is not valid base64');
    }
  }
  if (bytes.length !== KEY_BYTES) {
    throw new EncryptionError('DATA_ENCRYPTION_KEY must decode to exactly 32 bytes');
  }
  return bytes;
}

export interface FieldEncryption {
  encrypt(plaintext: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(`${VERSION}.`);
}

export function createFieldEncryption(
  rawKeys: { current: string; previous?: string[] } | null,
): FieldEncryption | null {
  if (!rawKeys) return null;

  const currentBytes = parseEncryptionKey(rawKeys.current);
  const previousBytes = (rawKeys.previous ?? []).map((key) => parseEncryptionKey(key)).filter((key) => key !== null);
  if (!currentBytes) return null;

  let currentKey: Promise<CryptoKey> | null = null;
  const previousKeys: Promise<CryptoKey>[] = [];

  const importKey = (bytes: Uint8Array): Promise<CryptoKey> =>
    crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

  const getCurrentKey = (): Promise<CryptoKey> => (currentKey ??= importKey(currentBytes));
  for (const bytes of previousBytes) previousKeys.push(importKey(bytes));

  return {
    async encrypt(plaintext: string): Promise<string> {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const key = await getCurrentKey();
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: AAD as BufferSource },
        key,
        new TextEncoder().encode(plaintext),
      );
      return `${VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
    },

    async decrypt(value: string): Promise<string> {
      // Legacy plaintext (written before encryption was configured) stays readable.
      if (!isEncrypted(value)) return value;

      const parts = value.split('.');
      if (parts.length !== 3 || parts[0] !== VERSION) throw new EncryptionError('Unrecognised ciphertext format');
      let iv: Uint8Array;
      let ciphertext: Uint8Array;
      try {
        iv = base64UrlToBytes(parts[1] ?? '');
        ciphertext = base64UrlToBytes(parts[2] ?? '');
      } catch {
        throw new EncryptionError('Malformed ciphertext');
      }
      if (iv.length !== IV_BYTES || ciphertext.length === 0) throw new EncryptionError('Malformed ciphertext');

      const candidates = [await getCurrentKey(), ...(await Promise.all(previousKeys))];
      for (const key of candidates) {
        try {
          const plaintext = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv as BufferSource, additionalData: AAD as BufferSource },
            key,
            ciphertext as BufferSource,
          );
          return new TextDecoder().decode(plaintext);
        } catch {
          // Try the previous key; if every candidate fails the value was tampered.
        }
      }
      throw new EncryptionError('Ciphertext failed authentication');
    },
  };
}
