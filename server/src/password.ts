import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 16384, r = 8, p = 1, KEYLEN = 32;

export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(secret.normalize('NFKC'), salt, KEYLEN, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifySecret(secret: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, rr, pp, saltB64, hashB64] = parts;
  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = scryptSync(secret.normalize('NFKC'), salt, expected.length, { N: Number(n), r: Number(rr), p: Number(pp) });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY23456789';
export function randomCode(prefix = 'QMB'): string {
  const bytes = randomBytes(7);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `${prefix}-${s.slice(0, 4)}-${s.slice(4, 7)}`;
}

export function randomPin(): string {
  const bytes = randomBytes(4);
  const n = ((bytes[0] << 24) ^ (bytes[1] << 16) ^ (bytes[2] << 8) ^ bytes[3]) >>> 0;
  return String(n % 1000000).padStart(6, '0');
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** كلمة مرور عشوائية للحسابات المبدئية. لا تُخزَّن في الكود ولا في المستودع. */
export function randomPassword(len = 14): string {
  const bytes = randomBytes(len);
  let out = '';
  for (const b of bytes) out += PW_ALPHABET[b % PW_ALPHABET.length];
  return out;
}
