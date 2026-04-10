import { Hono } from 'hono';
import {
  buildSetCookie,
  readSessionCookie,
  signSession,
  verifyPassword,
  verifySession,
  verifyUserPassword,
} from '../lib/auth.js';
import type { UserRow } from '../lib/auth.js';
import { db } from '../db.js';

export const authRouter = new Hono();

// ---------- 1e. Login rate limiting ----------
// Max 5 attempts per IP per minute (in-memory, resets on restart).
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

// POST /api/auth/login  { password: string } or { email: string, password: string }
authRouter.post('/login', async (c) => {
  const ip = c.req.header('x-forwarded-for') || c.req.header('x-real-ip') || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (entry && entry.resetAt > now && entry.count >= 5) {
    return c.json({ error: 'Too many login attempts. Try again in a minute.' }, 429);
  }
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60000 });
  } else {
    entry.count++;
  }

  let body: { password?: unknown; email?: unknown };
  try {
    body = (await c.req.json()) as { password?: unknown; email?: unknown };
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (typeof body.password !== 'string') {
    return c.json({ error: 'Missing password' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email : undefined;
  const user = verifyUserPassword(body.password, email);

  if (!user) {
    return c.json({ error: 'Invalid password' }, 401);
  }

  const cookie = buildSetCookie(signSession(user.id), 60 * 60 * 24 * 30);
  c.header('Set-Cookie', cookie);
  return c.json({
    ok: true,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

// POST /api/auth/logout  -- always 200, clears the cookie.
authRouter.post('/logout', (c) => {
  c.header('Set-Cookie', buildSetCookie('', 0));
  return c.json({ ok: true });
});

// GET /api/auth/me  -- probe used by the SPA to decide login vs dashboard.
authRouter.get('/me', (c) => {
  const session = readSessionCookie(c.req.header('cookie'));
  const userId = verifySession(session);
  if (userId) {
    const user = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(userId) as
      | Pick<UserRow, 'id' | 'name' | 'email' | 'role'>
      | undefined;
    return c.json({
      authenticated: true,
      user: user
        ? { id: user.id, name: user.name, email: user.email, role: user.role }
        : { id: userId, name: 'Admin', email: null, role: 'admin' },
    });
  }
  return c.json({ authenticated: false }, 401);
});
