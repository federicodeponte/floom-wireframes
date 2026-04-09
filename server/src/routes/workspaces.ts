import { Hono } from 'hono';
import { db, DEFAULT_WORKSPACE_ID } from '../db.js';
import { newWorkspaceId } from '../lib/ids.js';
import { buildWorkspaceCookie, WORKSPACE_COOKIE_NAME } from '../lib/workspace.js';
import type { WorkspaceRecord } from '../types.js';

export const workspacesRouter = new Hono();

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function ensureUniqueSlug(base: string): string {
  let slug = base;
  let attempt = 0;
  while (true) {
    const existing = db.prepare('SELECT id FROM workspaces WHERE slug = ?').get(slug) as { id: string } | undefined;
    if (!existing) return slug;
    attempt++;
    slug = `${base}-${attempt}`;
  }
}

// GET /api/workspaces -- list all workspaces with app counts
workspacesRouter.get('/', (c) => {
  const rows = db
    .prepare('SELECT * FROM workspaces ORDER BY created_at ASC')
    .all() as WorkspaceRecord[];

  const counts = db
    .prepare(
      'SELECT workspace_id, COUNT(*) as count FROM apps WHERE workspace_id IS NOT NULL GROUP BY workspace_id',
    )
    .all() as { workspace_id: string; count: number }[];

  const countMap = new Map(counts.map((r) => [r.workspace_id, r.count]));

  return c.json(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      icon: row.icon,
      app_count: countMap.get(row.id) ?? 0,
      created_at: row.created_at,
    })),
  );
});

// POST /api/workspaces -- create workspace
workspacesRouter.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    icon?: string;
  };
  if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'name is required' }, 400);
  }

  const id = newWorkspaceId();
  const slug = ensureUniqueSlug(slugify(body.name.trim()));
  const icon = body.icon?.trim() || null;

  db.prepare(
    'INSERT INTO workspaces (id, name, slug, icon) VALUES (?, ?, ?, ?)',
  ).run(id, body.name.trim(), slug, icon);

  const row = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRecord;
  return c.json(
    {
      id: row.id,
      name: row.name,
      slug: row.slug,
      icon: row.icon,
      app_count: 0,
      created_at: row.created_at,
    },
    201,
  );
});

// PATCH /api/workspaces/:id -- rename, change icon
workspacesRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRecord | undefined;
  if (!row) return c.json({ error: 'Workspace not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    icon?: string | null;
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ error: 'name must be a non-empty string' }, 400);
    }
    sets.push('name = ?');
    params.push(body.name.trim());
    // Also update slug
    const newSlug = ensureUniqueSlug(slugify(body.name.trim()));
    sets.push('slug = ?');
    params.push(newSlug);
  }
  if (body.icon !== undefined) {
    sets.push('icon = ?');
    params.push(body.icon?.trim() || null);
  }

  if (sets.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  params.push(id);
  db.prepare(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = ?`).run(...params);

  return c.json({ ok: true });
});

// DELETE /api/workspaces/:id -- delete workspace (move apps to default)
workspacesRouter.delete('/:id', (c) => {
  const id = c.req.param('id');

  if (id === DEFAULT_WORKSPACE_ID) {
    return c.json({ error: 'Cannot delete the default workspace' }, 400);
  }

  const row = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRecord | undefined;
  if (!row) return c.json({ error: 'Workspace not found' }, 404);

  // Move all apps, folders, workspace-level secrets, and documents to default workspace.
  db.prepare('UPDATE apps SET workspace_id = ? WHERE workspace_id = ?').run(DEFAULT_WORKSPACE_ID, id);
  db.prepare('UPDATE folders SET workspace_id = ? WHERE workspace_id = ?').run(DEFAULT_WORKSPACE_ID, id);
  db.prepare('UPDATE secrets SET workspace_id = ? WHERE workspace_id = ?').run(DEFAULT_WORKSPACE_ID, id);
  db.prepare('UPDATE documents SET workspace_id = ? WHERE workspace_id = ?').run(DEFAULT_WORKSPACE_ID, id);

  db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);

  return c.json({ ok: true });
});

// POST /api/workspaces/:id/switch -- set active workspace cookie
workspacesRouter.post('/:id/switch', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRecord | undefined;
  if (!row) return c.json({ error: 'Workspace not found' }, 404);

  c.header('Set-Cookie', buildWorkspaceCookie(id));

  return c.json({
    id: row.id,
    name: row.name,
    slug: row.slug,
    icon: row.icon,
    created_at: row.created_at,
  });
});
