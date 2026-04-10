import { Hono } from 'hono';
import { db } from '../db.js';
import { resolveWorkspaceId } from '../lib/workspace.js';

export const alertsRouter = new Hono();

interface AlertRow {
  id: string;
  workspace_id: string;
  level: string;
  category: string;
  title: string;
  detail: string | null;
  app_id: string | null;
  resolved: number;
  created_at: string;
}

/**
 * GET /api/alerts
 * List alerts for the active workspace.
 * Query params:
 *   ?level=critical     - filter by level
 *   ?resolved=false     - filter by resolved state (defaults to unresolved only)
 */
alertsRouter.get('/', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const levelFilter = c.req.query('level');
  const resolvedParam = c.req.query('resolved');

  // Default to showing only unresolved alerts.
  const showResolved = resolvedParam === 'true' || resolvedParam === '1';
  const showAll = resolvedParam === 'all';

  let query = 'SELECT * FROM alerts WHERE workspace_id = ?';
  const params: unknown[] = [wsId];

  if (!showAll) {
    query += ' AND resolved = ?';
    params.push(showResolved ? 1 : 0);
  }

  if (levelFilter) {
    query += ' AND level = ?';
    params.push(levelFilter);
  }

  query += ' ORDER BY created_at DESC LIMIT 200';

  const rows = db.prepare(query).all(...params) as AlertRow[];

  return c.json(
    rows.map((r) => ({
      id: r.id,
      level: r.level,
      category: r.category,
      title: r.title,
      detail: r.detail,
      app_id: r.app_id,
      resolved: r.resolved === 1,
      created_at: r.created_at,
    })),
  );
});

/**
 * POST /api/alerts/:id/resolve
 * Manually resolve an alert.
 */
alertsRouter.post('/:id/resolve', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const result = db
    .prepare('UPDATE alerts SET resolved = 1 WHERE id = ? AND workspace_id = ? AND resolved = 0')
    .run(c.req.param('id'), wsId);

  if (result.changes === 0) {
    return c.json({ error: 'Alert not found or already resolved' }, 404);
  }
  return c.json({ ok: true });
});

/**
 * POST /api/alerts/:id/dismiss
 * Alias for resolve.
 */
alertsRouter.post('/:id/dismiss', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const result = db
    .prepare('UPDATE alerts SET resolved = 1 WHERE id = ? AND workspace_id = ? AND resolved = 0')
    .run(c.req.param('id'), wsId);

  if (result.changes === 0) {
    return c.json({ error: 'Alert not found or already resolved' }, 404);
  }
  return c.json({ ok: true });
});
