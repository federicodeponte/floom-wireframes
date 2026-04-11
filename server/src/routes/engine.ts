import { Hono } from 'hono';
import type { Context } from 'hono';
import { db } from '../db.js';
import { newAppConnectionId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';

// ---------------------------------------------------------------------------
// Engine graph -- visual map of the workspace's apps + user-drawn "pipes"
// ---------------------------------------------------------------------------
//
// Apps themselves are workspace-scoped (see routes/apps.ts). Node positions
// and connections are layered on top per-user: two teammates can each drag
// the same workspace into a different shape without stepping on each other.
//
// Connections are VISUAL metadata only. They do not execute anything --
// Workflows (see routes/workflows.ts) remain the runtime engine. Federico
// was explicit about this: "don't confuse the pipeline term, this is the
// map, not the workflow runner."

export const engineRouter = new Hono();

type AppRow = {
  id: string;
  name: string;
  icon_url: string | null;
  status: string;
};

type PositionRow = {
  app_id: string;
  x: number;
  y: number;
};

type ConnectionRow = {
  id: string;
  source_app_id: string;
  target_app_id: string;
  label: string | null;
  created_at: string;
};

type LastRunRow = {
  app_id: string;
  status: string;
  started_at: string;
};

function requireUserId(c: Context): string | Response {
  const userId = c.req.header('x-floom-user-id');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  return userId;
}

// ---------------------------------------------------------------------------
// GET /api/engine/graph -- nodes + edges for the current workspace
// ---------------------------------------------------------------------------
engineRouter.get('/graph', (c) => {
  const userId = requireUserId(c);
  if (typeof userId !== 'string') return userId;
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const apps = db
    .prepare(
      'SELECT id, name, icon_url, status FROM apps WHERE workspace_id = ? ORDER BY created_at ASC',
    )
    .all(workspaceId) as AppRow[];

  const positions = db
    .prepare(
      'SELECT app_id, x, y FROM app_node_positions WHERE user_id = ? AND workspace_id = ?',
    )
    .all(userId, workspaceId) as PositionRow[];
  const posMap = new Map(positions.map((p) => [p.app_id, { x: p.x, y: p.y }]));

  // Only surface edges whose endpoints still exist in this workspace. If an
  // app was deleted we leave the row in place (cheap) but drop it from the
  // response so the UI never renders dangling arrows.
  const appIds = new Set(apps.map((a) => a.id));
  const rawConnections = db
    .prepare(
      `SELECT id, source_app_id, target_app_id, label, created_at
       FROM app_connections
       WHERE user_id = ? AND workspace_id = ?
       ORDER BY created_at ASC`,
    )
    .all(userId, workspaceId) as ConnectionRow[];
  const connections = rawConnections.filter(
    (conn) => appIds.has(conn.source_app_id) && appIds.has(conn.target_app_id),
  );

  // Last run status per app (to colour the node dot).
  const lastRuns = db
    .prepare(
      `SELECT r.app_id, r.status, r.started_at
       FROM runs r
       INNER JOIN (
         SELECT app_id, MAX(started_at) as max_started
         FROM runs GROUP BY app_id
       ) latest ON r.app_id = latest.app_id AND r.started_at = latest.max_started`,
    )
    .all() as LastRunRow[];
  const lastRunMap = new Map(
    lastRuns.map((r) => [r.app_id, { status: r.status, started_at: r.started_at }]),
  );

  const nodes = apps.map((app) => ({
    id: app.id,
    name: app.name,
    icon_url: app.icon_url,
    status: app.status,
    position: posMap.get(app.id) ?? null,
    last_run: lastRunMap.get(app.id) ?? null,
  }));

  const edges = connections.map((conn) => ({
    id: conn.id,
    source_app_id: conn.source_app_id,
    target_app_id: conn.target_app_id,
    label: conn.label,
    created_at: conn.created_at,
  }));

  return c.json({ nodes, edges });
});

// ---------------------------------------------------------------------------
// POST /api/engine/node-position -- upsert a node's position
// ---------------------------------------------------------------------------
engineRouter.post('/node-position', async (c) => {
  const userId = requireUserId(c);
  if (typeof userId !== 'string') return userId;
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const body = (await c.req.json().catch(() => ({}))) as {
    app_id?: unknown;
    x?: unknown;
    y?: unknown;
  };

  if (typeof body.app_id !== 'string' || !body.app_id) {
    return c.json({ error: 'app_id is required' }, 400);
  }
  if (typeof body.x !== 'number' || !Number.isFinite(body.x)) {
    return c.json({ error: 'x must be a finite number' }, 400);
  }
  if (typeof body.y !== 'number' || !Number.isFinite(body.y)) {
    return c.json({ error: 'y must be a finite number' }, 400);
  }

  // Verify the app belongs to this workspace. Prevents a user in workspace A
  // from reaching across and anchoring a node that lives in workspace B.
  const app = db
    .prepare('SELECT id FROM apps WHERE id = ? AND workspace_id = ?')
    .get(body.app_id, workspaceId) as { id: string } | undefined;
  if (!app) return c.json({ error: 'App not found in current workspace' }, 404);

  db.prepare(
    `INSERT INTO app_node_positions (user_id, workspace_id, app_id, x, y, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, workspace_id, app_id)
     DO UPDATE SET x = excluded.x, y = excluded.y, updated_at = datetime('now')`,
  ).run(userId, workspaceId, body.app_id, body.x, body.y);

  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /api/engine/connection -- create a pipe between two apps
// ---------------------------------------------------------------------------
engineRouter.post('/connection', async (c) => {
  const userId = requireUserId(c);
  if (typeof userId !== 'string') return userId;
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const body = (await c.req.json().catch(() => ({}))) as {
    source_app_id?: unknown;
    target_app_id?: unknown;
    label?: unknown;
  };

  if (typeof body.source_app_id !== 'string' || !body.source_app_id) {
    return c.json({ error: 'source_app_id is required' }, 400);
  }
  if (typeof body.target_app_id !== 'string' || !body.target_app_id) {
    return c.json({ error: 'target_app_id is required' }, 400);
  }
  if (body.source_app_id === body.target_app_id) {
    return c.json({ error: 'source and target must differ' }, 400);
  }
  const label =
    typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 120) : null;

  // Both endpoints must belong to the current workspace.
  const endpoints = db
    .prepare(
      `SELECT id FROM apps WHERE workspace_id = ? AND id IN (?, ?)`,
    )
    .all(workspaceId, body.source_app_id, body.target_app_id) as { id: string }[];
  if (endpoints.length !== 2) {
    return c.json({ error: 'both apps must belong to the current workspace' }, 404);
  }

  // Idempotent: if this exact edge already exists, return the existing row
  // instead of erroring. Lets the UI retry safely.
  const existing = db
    .prepare(
      `SELECT id, source_app_id, target_app_id, label, created_at
       FROM app_connections
       WHERE user_id = ? AND workspace_id = ? AND source_app_id = ? AND target_app_id = ?`,
    )
    .get(userId, workspaceId, body.source_app_id, body.target_app_id) as
    | ConnectionRow
    | undefined;
  if (existing) {
    return c.json(
      {
        id: existing.id,
        source_app_id: existing.source_app_id,
        target_app_id: existing.target_app_id,
        label: existing.label,
        created_at: existing.created_at,
      },
      200,
    );
  }

  const id = newAppConnectionId();
  db.prepare(
    `INSERT INTO app_connections (id, user_id, workspace_id, source_app_id, target_app_id, label)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, workspaceId, body.source_app_id, body.target_app_id, label);

  const row = db
    .prepare(
      `SELECT id, source_app_id, target_app_id, label, created_at
       FROM app_connections WHERE id = ?`,
    )
    .get(id) as ConnectionRow;

  return c.json(
    {
      id: row.id,
      source_app_id: row.source_app_id,
      target_app_id: row.target_app_id,
      label: row.label,
      created_at: row.created_at,
    },
    201,
  );
});

// ---------------------------------------------------------------------------
// DELETE /api/engine/connection/:id -- remove a pipe
// ---------------------------------------------------------------------------
engineRouter.delete('/connection/:id', (c) => {
  const userId = requireUserId(c);
  if (typeof userId !== 'string') return userId;
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = c.req.param('id');

  const row = db
    .prepare(
      'SELECT id FROM app_connections WHERE id = ? AND user_id = ? AND workspace_id = ?',
    )
    .get(id, userId, workspaceId) as { id: string } | undefined;
  if (!row) return c.json({ error: 'Connection not found' }, 404);

  db.prepare('DELETE FROM app_connections WHERE id = ?').run(id);
  return c.json({ ok: true });
});
