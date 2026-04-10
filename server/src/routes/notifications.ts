import { Hono } from 'hono';
import { db } from '../db.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import { newWebhookId } from '../lib/ids.js';

export const notificationsRouter = new Hono();

const VALID_EVENTS = ['run_failure', 'schedule_complete', 'workflow_paused'] as const;
type WebhookEvent = (typeof VALID_EVENTS)[number];

interface WebhookRow {
  id: string;
  workspace_id: string;
  url: string;
  events: string; // JSON array
  enabled: number;
  created_at: string;
}

/**
 * GET /api/notifications
 * List all webhooks for the active workspace.
 */
notificationsRouter.get('/', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const rows = db
    .prepare('SELECT * FROM notification_webhooks WHERE workspace_id = ? ORDER BY created_at DESC')
    .all(wsId) as WebhookRow[];

  return c.json(
    rows.map((r) => ({
      id: r.id,
      url: r.url,
      events: JSON.parse(r.events) as string[],
      enabled: r.enabled === 1,
      created_at: r.created_at,
    })),
  );
});

/**
 * POST /api/notifications
 * Create a new webhook.
 * Body: { url: string, events: string[] }
 */
notificationsRouter.post('/', async (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const body = (await c.req.json()) as { url?: string; events?: string[] };

  if (!body.url || typeof body.url !== 'string' || !body.url.startsWith('http')) {
    return c.json({ error: 'Invalid URL' }, 400);
  }

  const events = (body.events || []).filter((e): e is WebhookEvent =>
    VALID_EVENTS.includes(e as WebhookEvent),
  );
  if (events.length === 0) {
    return c.json({ error: 'At least one valid event required' }, 400);
  }

  const id = newWebhookId();
  db.prepare(
    'INSERT INTO notification_webhooks (id, workspace_id, url, events) VALUES (?, ?, ?, ?)',
  ).run(id, wsId, body.url, JSON.stringify(events));

  return c.json({ id, url: body.url, events, enabled: true, created_at: new Date().toISOString() }, 201);
});

/**
 * POST /api/notifications/:id/test
 * Send a test payload to the webhook URL.
 */
notificationsRouter.post('/:id/test', async (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const row = db
    .prepare('SELECT * FROM notification_webhooks WHERE id = ? AND workspace_id = ?')
    .get(c.req.param('id'), wsId) as WebhookRow | undefined;

  if (!row) return c.json({ error: 'Webhook not found' }, 404);

  try {
    const res = await fetch(row.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'test',
        timestamp: new Date().toISOString(),
        message: 'This is a test notification from Floom Docker.',
      }),
    });
    return c.json({ ok: true, status: res.status });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 502);
  }
});

/**
 * PATCH /api/notifications/:id
 * Toggle enabled state.
 */
notificationsRouter.patch('/:id', async (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const body = (await c.req.json()) as { enabled?: boolean };
  const row = db
    .prepare('SELECT * FROM notification_webhooks WHERE id = ? AND workspace_id = ?')
    .get(c.req.param('id'), wsId) as WebhookRow | undefined;

  if (!row) return c.json({ error: 'Webhook not found' }, 404);

  if (typeof body.enabled === 'boolean') {
    db.prepare('UPDATE notification_webhooks SET enabled = ? WHERE id = ?').run(
      body.enabled ? 1 : 0,
      row.id,
    );
  }

  return c.json({ ok: true });
});

/**
 * DELETE /api/notifications/:id
 * Remove a webhook.
 */
notificationsRouter.delete('/:id', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));
  const result = db
    .prepare('DELETE FROM notification_webhooks WHERE id = ? AND workspace_id = ?')
    .run(c.req.param('id'), wsId);

  if (result.changes === 0) return c.json({ error: 'Webhook not found' }, 404);
  return c.json({ ok: true });
});
