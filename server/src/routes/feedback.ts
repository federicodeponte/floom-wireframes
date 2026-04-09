import { Hono } from 'hono';
import { db } from '../db.js';
import { newFeedbackId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { FeedbackRecord, FeedbackCategory, FeedbackStatus } from '../types.js';

export const feedbackRouter = new Hono();

const VALID_CATEGORIES: FeedbackCategory[] = ['bug', 'feature', 'question', 'other'];
const VALID_STATUSES: FeedbackStatus[] = ['new', 'read', 'resolved'];

// POST /api/feedback -- submit feedback
feedbackRouter.post('/', async (c) => {
  let body: {
    category?: unknown;
    message?: unknown;
    email?: unknown;
    page_url?: unknown;
  };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const category = body.category as FeedbackCategory;
  if (!VALID_CATEGORIES.includes(category)) {
    return c.json({ error: `Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}` }, 400);
  }

  if (typeof body.message !== 'string' || body.message.trim().length === 0) {
    return c.json({ error: 'Message is required' }, 400);
  }

  const id = newFeedbackId();
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const userAgent = c.req.header('user-agent') || null;
  const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;
  const pageUrl = typeof body.page_url === 'string' ? body.page_url : null;

  db.prepare(
    `INSERT INTO feedback (id, workspace_id, category, message, email, page_url, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, workspaceId, category, body.message.trim(), email, pageUrl, userAgent);

  return c.json({ ok: true, id });
});

// GET /api/feedback -- list all feedback (optionally filtered by status)
feedbackRouter.get('/', (c) => {
  const statusFilter = c.req.query('status');
  let rows: FeedbackRecord[];
  if (statusFilter && VALID_STATUSES.includes(statusFilter as FeedbackStatus)) {
    rows = db
      .prepare('SELECT * FROM feedback WHERE status = ? ORDER BY created_at DESC')
      .all(statusFilter) as FeedbackRecord[];
  } else {
    rows = db
      .prepare('SELECT * FROM feedback ORDER BY created_at DESC')
      .all() as FeedbackRecord[];
  }
  return c.json(rows);
});

// GET /api/feedback/unread-count -- for the nav badge
feedbackRouter.get('/unread-count', (c) => {
  const { count } = db
    .prepare("SELECT COUNT(*) as count FROM feedback WHERE status = 'new'")
    .get() as { count: number };
  return c.json({ count });
});

// PATCH /api/feedback/:id -- update status
feedbackRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  let body: { status?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const status = body.status as FeedbackStatus;
  if (!VALID_STATUSES.includes(status)) {
    return c.json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` }, 400);
  }

  const result = db.prepare('UPDATE feedback SET status = ? WHERE id = ?').run(status, id);
  if (result.changes === 0) {
    return c.json({ error: 'Feedback not found' }, 404);
  }
  return c.json({ ok: true });
});

// DELETE /api/feedback/:id
feedbackRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  const result = db.prepare('DELETE FROM feedback WHERE id = ?').run(id);
  if (result.changes === 0) {
    return c.json({ error: 'Feedback not found' }, 404);
  }
  return c.json({ ok: true });
});
