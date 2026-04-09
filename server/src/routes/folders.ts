import { Hono } from 'hono';
import { db } from '../db.js';
import { newFolderId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { FolderRecord } from '../types.js';

export const foldersRouter = new Hono();

// GET /api/folders -- list folders in the active workspace, with app counts
foldersRouter.get('/', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const rows = db
    .prepare('SELECT * FROM folders WHERE workspace_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(workspaceId) as FolderRecord[];

  const counts = db
    .prepare(
      `SELECT folder_id, COUNT(*) as count FROM apps WHERE folder_id IS NOT NULL AND workspace_id = ? GROUP BY folder_id`,
    )
    .all(workspaceId) as { folder_id: string; count: number }[];

  const countMap = new Map(counts.map((r) => [r.folder_id, r.count]));

  return c.json(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      sort_order: row.sort_order,
      app_count: countMap.get(row.id) ?? 0,
      created_at: row.created_at,
    })),
  );
});

// POST /api/folders -- create a folder in the active workspace
foldersRouter.post('/', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const body = (await c.req.json().catch(() => ({}))) as { name?: string };
  if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'name is required' }, 400);
  }

  const id = newFolderId();
  const maxOrder = db
    .prepare('SELECT MAX(sort_order) as m FROM folders WHERE workspace_id = ?')
    .get(workspaceId) as { m: number | null };
  const sortOrder = (maxOrder.m ?? -1) + 1;

  db.prepare(
    'INSERT INTO folders (id, name, sort_order, workspace_id) VALUES (?, ?, ?, ?)',
  ).run(id, body.name.trim(), sortOrder, workspaceId);

  const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRecord;
  return c.json(
    {
      id: row.id,
      name: row.name,
      sort_order: row.sort_order,
      app_count: 0,
      created_at: row.created_at,
    },
    201,
  );
});

// PATCH /api/folders/:id -- rename a folder
foldersRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRecord | undefined;
  if (!row) return c.json({ error: 'Folder not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { name?: string };
  if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
    return c.json({ error: 'name is required' }, 400);
  }

  db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(body.name.trim(), id);

  return c.json({ ok: true });
});

// DELETE /api/folders/:id -- delete folder, move apps to root
foldersRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRecord | undefined;
  if (!row) return c.json({ error: 'Folder not found' }, 404);

  // Move all apps in this folder to root (folder_id = NULL)
  db.prepare('UPDATE apps SET folder_id = NULL WHERE folder_id = ?').run(id);
  db.prepare('DELETE FROM folders WHERE id = ?').run(id);

  return c.json({ ok: true });
});
