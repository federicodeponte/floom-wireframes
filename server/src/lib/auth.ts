import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR } from '../db.js';

// --- password ---------------------------------------------------------------

const PASSWORD_ENV = 'AUTH_PASSWORD';

/**
 * Returns the configured shared password. Throws synchronously if AUTH_PASSWORD
 * is not set. Intentionally strict so misconfigured deployments fail fast at
 * startup instead of silently accepting anything.
 */
export function getPassword(): string {
  const raw = process.env[PASSWORD_ENV];
  if (!raw || raw.trim().length === 0) {
    throw new Error(
      `[floom auth] ${PASSWORD_ENV} is not set. Refusing to start the server without a password. ` +
        `Set AUTH_PASSWORD in the environment (docker compose .env).`,
    );
  }
  return raw;
}

/**
 * Constant-time comparison between a user-supplied password and the configured
 * one. We hash both sides first so the buffers are guaranteed the same length
 * regardless of how odd the input is (crypto.timingSafeEqual requires equal
 * length buffers). Using sha256 here is just a length normalizer, NOT a
 * password hashing scheme -- the password is a shared secret, not a user
 * credential database.
 */
export function verifyPassword(input: string): boolean {
  if (typeof input !== 'string' || input.length === 0) return false;
  const expected = getPassword();
  const a = createHmac('sha256', 'floom-pw').update(input).digest();
  const b = createHmac('sha256', 'floom-pw').update(expected).digest();
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// --- cookie signing ---------------------------------------------------------

const SECRET_FILENAME = 'cookie_secret';

/**
 * Read the persistent cookie-signing secret from the data volume, creating it
 * on first run. Kept outside the container image so it survives rebuilds but
 * is unique per deployment.
 */
export function getCookieSecret(): Buffer {
  const path = join(DATA_DIR, SECRET_FILENAME);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) {
    const buf = readFileSync(path);
    if (buf.length >= 32) return buf;
    // Existing file is truncated somehow; regenerate.
  }
  const secret = randomBytes(32);
  writeFileSync(path, secret);
  try {
    chmodSync(path, 0o600);
  } catch {
    // best-effort; some filesystems (bind mounts) can reject chmod
  }
  return secret;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64');
}

/**
 * Create a signed session cookie value of the form
 *   base64url(expiryIso) + "." + base64url(hmacSha256(expiryIso))
 * Simple, self-contained, no DB lookup needed on verification.
 */
export function signSession(now: Date = new Date()): string {
  const expiry = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const secret = getCookieSecret();
  const sig = createHmac('sha256', secret).update(expiry).digest();
  return `${b64url(expiry)}.${b64url(sig)}`;
}

/**
 * Verify a session cookie. Returns true iff:
 *  - the value parses as "payload.signature"
 *  - the HMAC matches in constant time
 *  - the embedded expiry is in the future
 */
export function verifySession(cookieValue: string | undefined): boolean {
  if (!cookieValue || typeof cookieValue !== 'string') return false;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return false;
  const [expiryEnc, sigEnc] = parts;
  let expiryStr: string;
  let sig: Buffer;
  try {
    expiryStr = b64urlDecode(expiryEnc).toString('utf8');
    sig = b64urlDecode(sigEnc);
  } catch {
    return false;
  }

  const secret = getCookieSecret();
  const expected = createHmac('sha256', secret).update(expiryStr).digest();
  if (sig.length !== expected.length) return false;
  if (!timingSafeEqual(sig, expected)) return false;

  const expiry = Date.parse(expiryStr);
  if (Number.isNaN(expiry)) return false;
  if (expiry <= Date.now()) return false;
  return true;
}

// --- cookie header helpers --------------------------------------------------

export const SESSION_COOKIE_NAME = 'floom_session';

export function buildSetCookie(value: string, maxAgeSeconds: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  return parts.join('; ');
}

/**
 * Extract the session cookie value from a raw `Cookie` header, if present.
 */
export function readSessionCookie(cookieHeader: string | null | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const raw of cookieHeader.split(';')) {
    const eq = raw.indexOf('=');
    if (eq === -1) continue;
    const name = raw.slice(0, eq).trim();
    if (name === SESSION_COOKIE_NAME) {
      return raw.slice(eq + 1).trim();
    }
  }
  return undefined;
}
