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
import bcrypt from 'bcryptjs';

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

// --- user-based password verification ---------------------------------------

import { db } from '../db.js';

export interface UserRow {
  id: string;
  name: string;
  email: string | null;
  password_hash: string;
  role: 'admin' | 'member';
  created_at: string;
}

/**
 * Try to match a password against all users in the database.
 * If `email` is provided, only match that user.
 * Returns the matched user or null.
 */
export function verifyUserPassword(password: string, email?: string): UserRow | null {
  if (typeof password !== 'string' || password.length === 0) return null;

  if (email) {
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
    if (!user) return null;
    if (bcrypt.compareSync(password, user.password_hash)) return user;
    return null;
  }

  // No email: check password against all users (backwards-compatible single-password flow).
  const users = db.prepare('SELECT * FROM users').all() as UserRow[];
  for (const user of users) {
    if (bcrypt.compareSync(password, user.password_hash)) return user;
  }
  return null;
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
 *   base64url(userId:expiryIso) + "." + base64url(hmacSha256(userId:expiryIso))
 * Embeds the userId so we can identify who's logged in from the cookie alone.
 */
export function signSession(userId: string, now: Date = new Date()): string {
  const expiry = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const payload = `${userId}:${expiry}`;
  const secret = getCookieSecret();
  const sig = createHmac('sha256', secret).update(payload).digest();
  return `${b64url(payload)}.${b64url(sig)}`;
}

/**
 * Verify a session cookie. Returns the userId if valid, or null if invalid.
 * Supports both new format (userId:expiry) and old format (expiry only, returns 'user_admin').
 */
export function verifySession(cookieValue: string | undefined): string | null {
  if (!cookieValue || typeof cookieValue !== 'string') return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [payloadEnc, sigEnc] = parts;
  let payloadStr: string;
  let sig: Buffer;
  try {
    payloadStr = b64urlDecode(payloadEnc).toString('utf8');
    sig = b64urlDecode(sigEnc);
  } catch {
    return null;
  }

  const secret = getCookieSecret();
  const expected = createHmac('sha256', secret).update(payloadStr).digest();
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(sig, expected)) return null;

  // Parse payload: either "userId:expiryIso" or just "expiryIso" (old format)
  const colonIdx = payloadStr.indexOf(':');
  let userId: string;
  let expiryStr: string;

  if (colonIdx !== -1) {
    const candidate = payloadStr.slice(0, colonIdx);
    const rest = payloadStr.slice(colonIdx + 1);
    // Check if the part before the colon looks like a userId (not an ISO date)
    if (candidate.startsWith('usr_') || candidate === 'user_admin') {
      userId = candidate;
      expiryStr = rest;
    } else {
      // Old format: entire payload is the expiry (ISO dates contain colons)
      userId = 'user_admin';
      expiryStr = payloadStr;
    }
  } else {
    // No colon at all: old format
    userId = 'user_admin';
    expiryStr = payloadStr;
  }

  const expiry = Date.parse(expiryStr);
  if (Number.isNaN(expiry)) return null;
  if (expiry <= Date.now()) return null;
  return userId;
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
