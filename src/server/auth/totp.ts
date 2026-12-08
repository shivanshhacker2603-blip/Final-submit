/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30 s) and one-time recovery codes.
 *
 * WebCrypto keeps the implementation identical in Bun and the Worker. The
 * caller is responsible for replay protection: a valid code is only fresh if
 * its time step is greater than the last accepted step for that account, which
 * is enforced atomically in the database by the MFA service.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW_STEPS = 1;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(value: string): Uint8Array {
  const normalized = value.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index === -1) throw new Error('Invalid base32 character');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

function counterBytes(step: number): Uint8Array {
  const bytes = new Uint8Array(8);
  let value = step;
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = value & 0xff;
    value = Math.floor(value / 256);
  }
  return bytes;
}

async function hmac(secret: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', secret as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, [
    'sign',
  ]);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, message as BufferSource));
}

/** The 6-digit code for an explicit RFC time step (tests use this with vectors). */
export async function totpCodeForStep(secretBase32: string, step: number): Promise<string> {
  const digest = await hmac(base32Decode(secretBase32), counterBytes(step));
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

export async function totpCodeAt(secretBase32: string, atMs: number): Promise<string> {
  return totpCodeForStep(secretBase32, Math.floor(atMs / 1000 / STEP_SECONDS));
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

/**
 * Returns the matched time step, or null. The window admits one step of clock
 * drift; the caller must still reject a step it has already accepted.
 */
export async function verifyTotp(
  secretBase32: string,
  code: string,
  atMs: number,
  windowSteps = WINDOW_STEPS,
): Promise<number | null> {
  const normalized = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return null;
  const current = Math.floor(atMs / 1000 / STEP_SECONDS);

  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const step = current + offset;
    if (step < 0) continue;
    const expected = await totpCodeForStep(secretBase32, step);
    if (constantTimeEqual(normalized, expected)) return step;
  }
  return null;
}

export function totpProvisioningUri(input: { secret: string; issuer: string; account: string }): string {
  const label = encodeURIComponent(`${input.issuer}:${input.account}`);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function hashRecoveryCode(code: string): Promise<string> {
  const normalized = code.toUpperCase().replace(/[^A-Z2-7]/g, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Ten one-time codes, ~80 bits each, displayed grouped as XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const raw = base32Encode(crypto.getRandomValues(new Uint8Array(10)));
    return raw.match(/.{1,4}/g)?.join('-') ?? raw;
  });
}

export const TOTP_STEP_SECONDS = STEP_SECONDS;
