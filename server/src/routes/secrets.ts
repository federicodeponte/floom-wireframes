import { Hono } from 'hono';
import { db } from '../db.js';
import { newSecretId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { SecretRecord } from '../types.js';

export const secretsRouter = new Hono();

// POST /api/secrets -- store a secret (global or per-app, workspace-scoped)
secretsRouter.post('/', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    value?: string;
    app_id?: string | null;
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

  const appId = body.app_id ?? null;

  // Validate app_id references a real app if provided.
  if (appId !== null) {
    const app = db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
    if (!app) {
      return c.json({ error: 'App not found' }, 404);
    }
  }

  // Upsert by (name, coalesced app_id) within the same workspace.
  const existing = db
    .prepare(
      `SELECT id FROM secrets WHERE name = ? AND COALESCE(app_id, '__global__') = ? AND COALESCE(workspace_id, '__none__') = ?`,
    )
    .get(body.name, appId ?? '__global__', appId ? '__none__' : workspaceId) as { id: string } | undefined;

  if (existing) {
    db.prepare('UPDATE secrets SET value = ? WHERE id = ?').run(
      body.value,
      existing.id,
    );
  } else {
    // App-scoped secrets: workspace_id is NULL (inherited from the app).
    // Workspace-level secrets: workspace_id is set.
    const wsId = appId ? null : workspaceId;
    db.prepare(
      'INSERT INTO secrets (id, name, value, app_id, workspace_id) VALUES (?, ?, ?, ?, ?)',
    ).run(newSecretId(), body.name, body.value, appId, wsId);
  }

  return c.json({ name: body.name, app_id: appId, ok: true });
});

// GET /api/secrets -- list names only (never returns values)
// Optional query: ?app_id=xxx returns secrets relevant to that app (per-app + workspace-level + truly global).
// Merge order: app-level > workspace-level > global (workspace_id IS NULL AND app_id IS NULL).
secretsRouter.get('/', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const appId = c.req.query('app_id') ?? null;

  if (appId !== null) {
    // Return per-app secrets + workspace-level secrets + truly global (legacy) secrets.
    const rows = db
      .prepare(
        `SELECT id, name, app_id, created_at FROM secrets
         WHERE app_id = ?
            OR (app_id IS NULL AND workspace_id = ?)
            OR (app_id IS NULL AND workspace_id IS NULL)
         ORDER BY app_id IS NULL ASC, name ASC`,
      )
      .all(appId, workspaceId) as Pick<SecretRecord, 'id' | 'name' | 'app_id' | 'created_at'>[];
    return c.json(rows);
  }

  // Return workspace-level secrets + truly global secrets.
  const rows = db
    .prepare(
      `SELECT id, name, app_id, created_at FROM secrets
       WHERE (app_id IS NULL AND workspace_id = ?)
          OR (app_id IS NULL AND workspace_id IS NULL)
       ORDER BY name ASC`,
    )
    .all(workspaceId) as Pick<SecretRecord, 'id' | 'name' | 'app_id' | 'created_at'>[];
  return c.json(rows);
});

// DELETE /api/secrets/:name
// Optional query: ?app_id=xxx deletes per-app secret; no query param deletes global.
secretsRouter.delete('/:name', (c) => {
  const name = c.req.param('name');
  const appId = c.req.query('app_id') ?? null;

  let changes: number;
  if (appId !== null) {
    ({ changes } = db
      .prepare('DELETE FROM secrets WHERE name = ? AND app_id = ?')
      .run(name, appId));
  } else {
    ({ changes } = db
      .prepare('DELETE FROM secrets WHERE name = ? AND app_id IS NULL')
      .run(name));
  }
  if (changes === 0) return c.json({ error: 'Secret not found' }, 404);
  return c.json({ ok: true });
});
