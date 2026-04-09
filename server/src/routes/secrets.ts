import { Hono } from 'hono';
import { db } from '../db.js';
import type { SecretRecord } from '../types.js';

export const secretsRouter = new Hono();

// POST /api/secrets -- store a secret
secretsRouter.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    value?: string;
  };
  if (!body.name || typeof body.name !== 'string') {
    return c.json({ error: '`name` must be a non-empty string' }, 400);
  }
  if (typeof body.value !== 'string') {
    return c.json({ error: '`value` must be a string' }, 400);
  }
  if (!/^[A-Z_][A-Z0-9_]*$/.test(body.name)) {
    return c.json(
      { error: '`name` must be UPPER_SNAKE_CASE (like a Unix env var)' },
      400,
    );
  }

  db.prepare(
    `INSERT INTO secrets (name, value) VALUES (?, ?)
     ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
  ).run(body.name, body.value);

  return c.json({ name: body.name, ok: true });
});

// GET /api/secrets -- list names only (never returns values)
secretsRouter.get('/', (c) => {
  const rows = db
    .prepare('SELECT name, created_at FROM secrets ORDER BY name ASC')
    .all() as Pick<SecretRecord, 'name' | 'created_at'>[];
  return c.json(rows);
});

// DELETE /api/secrets/:name
secretsRouter.delete('/:name', (c) => {
  const name = c.req.param('name');
  const { changes } = db.prepare('DELETE FROM secrets WHERE name = ?').run(name);
  if (changes === 0) return c.json({ error: 'Secret not found' }, 404);
  return c.json({ ok: true });
});
