import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { db } from '../db.js';
import { newUserId } from '../lib/ids.js';
import { readSessionCookie, verifySession } from '../lib/auth.js';
import type { UserRow } from '../lib/auth.js';

export const usersRouter = new Hono();

type SafeUser = Omit<UserRow, 'password_hash'>;

function toSafe(row: UserRow): SafeUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    created_at: row.created_at,
  };
}

/** Extract user ID from the session cookie, or null. */
function getSessionUserId(c: { req: { header(name: string): string | undefined } }): string | null {
  const session = readSessionCookie(c.req.header('cookie'));
  return verifySession(session);
}

/** Get the current user row, or null. */
function getCurrentUser(c: { req: { header(name: string): string | undefined } }): UserRow | null {
  const userId = getSessionUserId(c);
  if (!userId) return null;
  return (db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined) ?? null;
}

// GET /api/users -- list all users (admin only)
usersRouter.get('/', (c) => {
  const me = getCurrentUser(c);
  if (!me || me.role !== 'admin') {
    return c.json({ error: 'Admin access required' }, 403);
  }
  const rows = db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as UserRow[];
  return c.json(rows.map(toSafe));
});

// POST /api/users -- create user (admin only)
usersRouter.post('/', async (c) => {
  const me = getCurrentUser(c);
  if (!me || me.role !== 'admin') {
    return c.json({ error: 'Admin access required' }, 403);
  }

  let body: { name?: unknown; email?: unknown; password?: unknown; role?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (typeof body.name !== 'string' || body.name.trim().length === 0) {
    return c.json({ error: 'Name is required' }, 400);
  }
  if (typeof body.password !== 'string' || body.password.length < 4) {
    return c.json({ error: 'Password must be at least 4 characters' }, 400);
  }

  const email = typeof body.email === 'string' && body.email.trim().length > 0
    ? body.email.trim()
    : null;
  const role = body.role === 'admin' ? 'admin' : 'member';

  // Check email uniqueness.
  if (email) {
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return c.json({ error: 'A user with this email already exists' }, 409);
    }
  }

  const id = newUserId();
  const hash = bcrypt.hashSync(body.password, 10);
  db.prepare(
    'INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
  ).run(id, body.name.trim(), email, hash, role);

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
  return c.json(toSafe(row), 201);
});

// PATCH /api/users/:id -- update user (admin or self)
usersRouter.patch('/:id', async (c) => {
  const me = getCurrentUser(c);
  if (!me) return c.json({ error: 'Unauthorized' }, 401);

  const targetId = c.req.param('id');
  const isSelf = me.id === targetId;
  if (!isSelf && me.role !== 'admin') {
    return c.json({ error: 'Admin access required' }, 403);
  }

  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as UserRow | undefined;
  if (!target) return c.json({ error: 'User not found' }, 404);

  let body: { name?: unknown; email?: unknown; password?: unknown; role?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const updates: string[] = [];
  const values: unknown[] = [];

  if (typeof body.name === 'string' && body.name.trim().length > 0) {
    updates.push('name = ?');
    values.push(body.name.trim());
  }

  if (typeof body.email === 'string') {
    const email = body.email.trim().length > 0 ? body.email.trim() : null;
    if (email) {
      const existing = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, targetId);
      if (existing) return c.json({ error: 'A user with this email already exists' }, 409);
    }
    updates.push('email = ?');
    values.push(email);
  }

  if (typeof body.password === 'string' && body.password.length >= 4) {
    updates.push('password_hash = ?');
    values.push(bcrypt.hashSync(body.password, 10));
  }

  // Only admins can change roles, and you can't demote yourself.
  if (typeof body.role === 'string' && me.role === 'admin' && !isSelf) {
    const role = body.role === 'admin' ? 'admin' : 'member';
    updates.push('role = ?');
    values.push(role);
  }

  if (updates.length === 0) {
    return c.json({ error: 'No valid fields to update' }, 400);
  }

  values.push(targetId);
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as UserRow;
  return c.json(toSafe(updated));
});

// DELETE /api/users/:id -- delete user (admin only, can't delete self)
usersRouter.delete('/:id', (c) => {
  const me = getCurrentUser(c);
  if (!me || me.role !== 'admin') {
    return c.json({ error: 'Admin access required' }, 403);
  }

  const targetId = c.req.param('id');
  if (targetId === me.id) {
    return c.json({ error: 'Cannot delete your own account' }, 400);
  }

  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
  if (!target) return c.json({ error: 'User not found' }, 404);

  db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  return c.json({ ok: true });
});
