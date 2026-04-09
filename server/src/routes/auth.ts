import { Hono } from 'hono';
import {
  buildSetCookie,
  readSessionCookie,
  signSession,
  verifyPassword,
  verifySession,
} from '../lib/auth.js';

export const authRouter = new Hono();

// POST /api/auth/login  { password: string }
authRouter.post('/login', async (c) => {
  let body: { password?: unknown };
  try {
    body = (await c.req.json()) as { password?: unknown };
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (typeof body.password !== 'string') {
    return c.json({ error: 'Missing password' }, 400);
  }

  if (!verifyPassword(body.password)) {
    // Generic message on purpose: do not leak anything useful.
    return c.json({ error: 'Invalid password' }, 401);
  }

  const cookie = buildSetCookie(signSession(), 60 * 60 * 24 * 30);
  c.header('Set-Cookie', cookie);
  return c.json({ ok: true });
});

// POST /api/auth/logout  -- always 200, clears the cookie.
authRouter.post('/logout', (c) => {
  c.header('Set-Cookie', buildSetCookie('', 0));
  return c.json({ ok: true });
});

// GET /api/auth/me  -- probe used by the SPA to decide login vs dashboard.
authRouter.get('/me', (c) => {
  const session = readSessionCookie(c.req.header('cookie'));
  if (verifySession(session)) {
    return c.json({ authenticated: true });
  }
  return c.json({ authenticated: false }, 401);
});
