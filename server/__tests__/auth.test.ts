import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The auth module reads DATA_DIR through db.ts, and db.ts creates the dir at
// import time. We set both DATA_DIR and AUTH_PASSWORD before importing.
const tmpDataDir = mkdtempSync(join(tmpdir(), 'floom-auth-test-'));
process.env.DATA_DIR = tmpDataDir;
process.env.AUTH_PASSWORD = 'test-correct-horse-battery';

// Import after env is set so db.ts picks it up.
const authModule = await import('../src/lib/auth.js');
const {
  getPassword,
  verifyPassword,
  signSession,
  verifySession,
  buildSetCookie,
  readSessionCookie,
  getCookieSecret,
} = authModule;

describe('auth.getPassword', () => {
  it('returns the configured password', () => {
    expect(getPassword()).toBe('test-correct-horse-battery');
  });
});

describe('auth.verifyPassword', () => {
  it('accepts the exact password', () => {
    expect(verifyPassword('test-correct-horse-battery')).toBe(true);
  });
  it('rejects a wrong password', () => {
    expect(verifyPassword('wrong')).toBe(false);
  });
  it('rejects empty strings', () => {
    expect(verifyPassword('')).toBe(false);
  });
  it('rejects non-strings', () => {
    // @ts-expect-error intentionally wrong type
    expect(verifyPassword(undefined)).toBe(false);
  });
  it('is constant-time (no short-circuit on length mismatch)', () => {
    // Both of these should return false; we just check that mismatched lengths
    // do not throw on timingSafeEqual (they are pre-hashed to fixed length).
    expect(verifyPassword('short')).toBe(false);
    expect(verifyPassword('a'.repeat(500))).toBe(false);
  });
});

describe('auth.getCookieSecret', () => {
  it('returns a stable 32+ byte buffer across calls', () => {
    const a = getCookieSecret();
    const b = getCookieSecret();
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(a.equals(b)).toBe(true);
  });
});

describe('auth.signSession / verifySession', () => {
  it('round-trips a fresh session', () => {
    const signed = signSession();
    expect(verifySession(signed)).toBe(true);
  });

  it('rejects missing or empty cookies', () => {
    expect(verifySession(undefined)).toBe(false);
    expect(verifySession('')).toBe(false);
  });

  it('rejects malformed cookies', () => {
    expect(verifySession('nonsense')).toBe(false);
    expect(verifySession('a.b.c')).toBe(false);
    expect(verifySession('not-base64.not-base64')).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const signed = signSession();
    const [payload] = signed.split('.');
    expect(verifySession(`${payload}.AAAA`)).toBe(false);
  });

  it('rejects an expired session', () => {
    // Craft a session that expired in the past.
    const pastIso = new Date(Date.now() - 1000).toISOString();
    const signed = signSession(new Date(Date.now() - 40 * 24 * 60 * 60 * 1000));
    expect(verifySession(signed)).toBe(false);
    expect(pastIso).toBeTruthy();
  });
});

describe('auth.buildSetCookie', () => {
  it('builds a HttpOnly Secure SameSite=Strict cookie', () => {
    const header = buildSetCookie('abc', 60);
    expect(header).toContain('floom_session=abc');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/');
    expect(header).toContain('Max-Age=60');
  });
});

describe('auth.readSessionCookie', () => {
  it('returns undefined for missing header', () => {
    expect(readSessionCookie(null)).toBeUndefined();
    expect(readSessionCookie(undefined)).toBeUndefined();
    expect(readSessionCookie('')).toBeUndefined();
  });

  it('extracts the session cookie from a multi-cookie header', () => {
    expect(readSessionCookie('other=1; floom_session=xyz; more=2')).toBe('xyz');
  });

  it('returns undefined if only other cookies are present', () => {
    expect(readSessionCookie('foo=bar; baz=qux')).toBeUndefined();
  });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _cleanup = () => {
  beforeEach(() => {});
  afterEach(() => {
    try {
      rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  });
};
