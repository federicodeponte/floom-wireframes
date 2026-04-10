import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { db } from '../db.js';
import { newHubEntryId, newVoteId, newCommentId } from '../lib/ids.js';
import { readSessionCookie } from '../lib/auth.js';
import { ensureHubEntryDemo } from '../services/hub-demo.js';
import type { HubEntryRecord } from '../types.js';

function sessionHash(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  // Extract the raw session cookie value
  for (const raw of cookieHeader.split(';')) {
    const eq = raw.indexOf('=');
    if (eq === -1) continue;
    const name = raw.slice(0, eq).trim();
    if (name === 'floom_session') {
      const val = raw.slice(eq + 1).trim();
      if (!val) return null;
      return createHash('sha256').update(val).digest('hex');
    }
  }
  return null;
}

export const hubRouter = new Hono();

function rowToEntry(row: HubEntryRecord): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    source_url: row.source_url,
    manifest_url: row.manifest_url,
    category: row.category,
    author: row.author,
    icon: row.icon,
    featured: row.featured === 1,
    deploy_count: row.deploy_count,
    created_at: row.created_at,
    // Optional live demo link. Coerce nulls to '' so the client can treat empty as "no run button".
    try_url: row.try_url ?? '',
    demo_app_id: row.demo_app_id ?? null,
    is_private: row.is_private === 1,
  };
}

/**
 * Fire-and-forget wrapper around ensureHubEntryDemo so the HTTP caller
 * doesn't block on a 30-60s docker build. Errors are already logged by the
 * service; we just swallow them here so an unhandled rejection can't crash
 * the server.
 */
function triggerDemoInBackground(entryId: string): void {
  setImmediate(() => {
    const row = db
      .prepare('SELECT * FROM hub_entries WHERE id = ?')
      .get(entryId) as HubEntryRecord | undefined;
    if (!row) return;
    ensureHubEntryDemo(row).catch((err) => {
      console.error(`[hub] background demo import failed for ${entryId}:`, err);
    });
  });
}

// GET /api/hub -- list hub entries. Optional ?category= and ?sort= filters. Public (no auth).
hubRouter.get('/', (c) => {
  const category = c.req.query('category');
  const sort = c.req.query('sort') || 'trending';
  const hash = sessionHash(c.req.header('cookie'));

  let orderBy: string;
  switch (sort) {
    case 'popular':
      orderBy = 'vote_count DESC, h.created_at DESC';
      break;
    case 'newest':
      orderBy = 'h.created_at DESC';
      break;
    case 'deploys':
      orderBy = 'h.deploy_count DESC, h.created_at DESC';
      break;
    case 'trending':
    default:
      orderBy = 'recent_votes DESC, vote_count DESC, h.created_at DESC';
      break;
  }

  const sql = `
    SELECT h.*,
      (SELECT COUNT(*) FROM hub_votes v WHERE v.hub_entry_id = h.id) AS vote_count,
      (SELECT COUNT(*) FROM hub_comments c WHERE c.hub_entry_id = h.id) AS comment_count,
      (SELECT COUNT(*) FROM hub_votes v WHERE v.hub_entry_id = h.id
        AND v.created_at >= datetime('now', '-7 days')) AS recent_votes
    FROM hub_entries h
    ${category ? 'WHERE h.category = ?' : ''}
    ORDER BY ${orderBy}
  `;

  const rows = (category
    ? db.prepare(sql).all(category)
    : db.prepare(sql).all()) as Array<HubEntryRecord & { vote_count: number; comment_count: number; recent_votes: number }>;

  return c.json(rows.map((row) => ({
    ...rowToEntry(row),
    vote_count: row.vote_count,
    comment_count: row.comment_count,
  })));
});

// GET /api/hub/:slug -- single entry. Public.
hubRouter.get('/:slug', (c) => {
  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM hub_entries WHERE slug = ?')
    .get(slug) as HubEntryRecord | undefined;
  if (!row) return c.json({ error: 'Hub entry not found' }, 404);
  return c.json(rowToEntry(row));
});

// POST /api/hub/:slug/deploy-count -- increment deploy counter. Public so the
// public import flow can bump it without an auth cookie.
hubRouter.post('/:slug/deploy-count', (c) => {
  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM hub_entries WHERE slug = ?')
    .get(slug) as HubEntryRecord | undefined;
  if (!row) return c.json({ error: 'Hub entry not found' }, 404);
  db.prepare('UPDATE hub_entries SET deploy_count = deploy_count + 1 WHERE slug = ?').run(slug);
  return c.json({ ok: true, deploy_count: row.deploy_count + 1 });
});

// ------------------------------- votes + comments (public, session-based) ---------

// POST /api/hub/:slug/vote -- toggle upvote. Requires a session cookie.
hubRouter.post('/:slug/vote', async (c) => {
  const slug = c.req.param('slug');
  const hash = sessionHash(c.req.header('cookie'));
  if (!hash) return c.json({ error: 'Session required' }, 401);

  const entry = db.prepare('SELECT id FROM hub_entries WHERE slug = ?').get(slug) as { id: string } | undefined;
  if (!entry) return c.json({ error: 'Hub entry not found' }, 404);

  const existing = db.prepare('SELECT id FROM hub_votes WHERE hub_entry_id = ? AND session_hash = ?').get(entry.id, hash) as { id: string } | undefined;
  if (existing) {
    db.prepare('DELETE FROM hub_votes WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO hub_votes (id, hub_entry_id, session_hash) VALUES (?, ?, ?)').run(newVoteId(), entry.id, hash);
  }

  const count = (db.prepare('SELECT COUNT(*) as c FROM hub_votes WHERE hub_entry_id = ?').get(entry.id) as { c: number }).c;
  return c.json({ voted: !existing, count });
});

// GET /api/hub/:slug/votes -- get vote count + whether current session voted.
hubRouter.get('/:slug/votes', (c) => {
  const slug = c.req.param('slug');
  const hash = sessionHash(c.req.header('cookie'));

  const entry = db.prepare('SELECT id FROM hub_entries WHERE slug = ?').get(slug) as { id: string } | undefined;
  if (!entry) return c.json({ error: 'Hub entry not found' }, 404);

  const count = (db.prepare('SELECT COUNT(*) as c FROM hub_votes WHERE hub_entry_id = ?').get(entry.id) as { c: number }).c;
  const voted = hash
    ? !!(db.prepare('SELECT 1 FROM hub_votes WHERE hub_entry_id = ? AND session_hash = ?').get(entry.id, hash))
    : false;
  return c.json({ count, voted });
});

// POST /api/hub/:slug/comments -- add a comment. Requires session.
hubRouter.post('/:slug/comments', async (c) => {
  const slug = c.req.param('slug');
  const hash = sessionHash(c.req.header('cookie'));
  if (!hash) return c.json({ error: 'Session required' }, 401);

  const entry = db.prepare('SELECT id FROM hub_entries WHERE slug = ?').get(slug) as { id: string } | undefined;
  if (!entry) return c.json({ error: 'Hub entry not found' }, 404);

  const body = await c.req.json().catch(() => ({})) as { text?: string };
  if (!body.text || typeof body.text !== 'string' || !body.text.trim()) {
    return c.json({ error: '"text" is required' }, 400);
  }

  const id = newCommentId();
  db.prepare('INSERT INTO hub_comments (id, hub_entry_id, session_hash, text) VALUES (?, ?, ?, ?)').run(id, entry.id, hash, body.text.trim());

  const comment = db.prepare('SELECT id, text, created_at FROM hub_comments WHERE id = ?').get(id) as { id: string; text: string; created_at: string };
  return c.json(comment, 201);
});

// GET /api/hub/:slug/comments -- list comments, newest first.
hubRouter.get('/:slug/comments', (c) => {
  const slug = c.req.param('slug');
  const hash = sessionHash(c.req.header('cookie'));

  const entry = db.prepare('SELECT id FROM hub_entries WHERE slug = ?').get(slug) as { id: string } | undefined;
  if (!entry) return c.json({ error: 'Hub entry not found' }, 404);

  const rows = db.prepare(
    'SELECT id, session_hash, text, created_at FROM hub_comments WHERE hub_entry_id = ? ORDER BY created_at DESC',
  ).all(entry.id) as Array<{ id: string; session_hash: string; text: string; created_at: string }>;

  return c.json(rows.map((r) => ({
    id: r.id,
    text: r.text,
    created_at: r.created_at,
    is_own: hash ? r.session_hash === hash : false,
  })));
});

// DELETE /api/hub/comments/:id -- delete own comment (or admin).
hubRouter.delete('/comments/:id', (c) => {
  const id = c.req.param('id');
  const hash = sessionHash(c.req.header('cookie'));

  const comment = db.prepare('SELECT id, session_hash FROM hub_comments WHERE id = ?').get(id) as { id: string; session_hash: string } | undefined;
  if (!comment) return c.json({ error: 'Comment not found' }, 404);

  // Allow delete if own comment OR if the request has a valid auth session (admin)
  const isOwn = hash && comment.session_hash === hash;
  const isAdmin = !!readSessionCookie(c.req.header('cookie'));
  if (!isOwn && !isAdmin) return c.json({ error: 'Forbidden' }, 403);

  db.prepare('DELETE FROM hub_comments WHERE id = ?').run(id);
  return c.json({ ok: true });
});

// ------------------------------- admin ---------------------------------
// These mutate the hub index. The main app registers the public GETs
// openly and mounts the admin routes behind the global /api/* auth gate,
// so reaching the handlers below already implies a valid session.

// POST /api/hub -- add new entry
hubRouter.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    slug?: unknown;
    name?: unknown;
    description?: unknown;
    source_url?: unknown;
    manifest_url?: unknown;
    category?: unknown;
    author?: unknown;
    icon?: unknown;
    featured?: unknown;
  };

  const required: Array<[string, unknown]> = [
    ['slug', body.slug],
    ['name', body.name],
    ['description', body.description],
    ['source_url', body.source_url],
    ['manifest_url', body.manifest_url],
  ];
  for (const [field, val] of required) {
    if (typeof val !== 'string' || !val.trim()) {
      return c.json({ error: `"${field}" is required` }, 400);
    }
  }

  const slug = String(body.slug).trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return c.json(
      { error: 'slug must be kebab-case: lowercase letters, digits, and dashes only' },
      400,
    );
  }

  const existing = db.prepare('SELECT id FROM hub_entries WHERE slug = ?').get(slug) as
    | { id: string }
    | undefined;
  if (existing) {
    return c.json({ error: `slug "${slug}" already exists` }, 409);
  }

  const id = newHubEntryId();
  const featured = body.featured === true || body.featured === 1 ? 1 : 0;

  db.prepare(
    `INSERT INTO hub_entries
       (id, slug, name, description, source_url, manifest_url, category, author, icon, featured)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    slug,
    String(body.name).trim(),
    String(body.description).trim(),
    String(body.source_url).trim(),
    String(body.manifest_url).trim(),
    typeof body.category === 'string' && body.category.trim() ? body.category.trim() : null,
    typeof body.author === 'string' && body.author.trim() ? body.author.trim() : null,
    typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : null,
    featured,
  );

  const row = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord;

  // Kick off auto-deploy into the shared hub-demos workspace. Runs in the
  // background so the create response returns immediately; the client polls
  // GET /api/hub to pick up the populated try_url once the build finishes.
  triggerDemoInBackground(id);

  return c.json(rowToEntry(row), 201);
});

// POST /api/hub/:id/refresh-demo -- force a fresh auto-deploy for an entry.
// Useful when the upstream repo has changed or the last attempt failed.
// Clears demo_app_id + try_url first so ensureHubEntryDemo re-imports from
// scratch rather than reusing the stale app.
hubRouter.post('/:id/refresh-demo', async (c) => {
  const id = c.req.param('id');
  const row = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord | undefined;
  if (!row) return c.json({ error: 'Hub entry not found' }, 404);

  // Reset so ensureHubEntryDemo treats this as a fresh import. We deliberately
  // do NOT delete the old app row here; if the re-import fails, the previous
  // demo_app_id is already cleared and the hub entry simply falls back to
  // "Deploy to my instance" until a future refresh succeeds.
  db.prepare('UPDATE hub_entries SET demo_app_id = NULL, try_url = \'\' WHERE id = ?').run(id);

  const fresh = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord;

  const result = await ensureHubEntryDemo(fresh, { force: true });
  if (!result) {
    return c.json(
      { ok: false, error: 'Demo import failed, see server logs' },
      502,
    );
  }

  const updated = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord;
  return c.json(rowToEntry(updated));
});

// PATCH /api/hub/:id -- update an entry
hubRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const row = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord | undefined;
  if (!row) return c.json({ error: 'Hub entry not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  const sets: string[] = [];
  const params: unknown[] = [];

  const stringFields: Array<keyof HubEntryRecord> = [
    'name',
    'description',
    'source_url',
    'manifest_url',
    'category',
    'author',
    'icon',
    'try_url',
  ];
  for (const field of stringFields) {
    if (body[field] !== undefined) {
      const val = body[field];
      if (val === null) {
        sets.push(`${field} = NULL`);
        continue;
      }
      if (typeof val !== 'string') {
        return c.json({ error: `"${field}" must be a string or null` }, 400);
      }
      sets.push(`${field} = ?`);
      params.push(val);
    }
  }

  if (body.featured !== undefined) {
    const f = body.featured === true || body.featured === 1 ? 1 : 0;
    sets.push('featured = ?');
    params.push(f);
  }

  if (sets.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  params.push(id);
  db.prepare(`UPDATE hub_entries SET ${sets.join(', ')} WHERE id = ?`).run(...params);

  const updated = db
    .prepare('SELECT * FROM hub_entries WHERE id = ?')
    .get(id) as HubEntryRecord;
  return c.json(rowToEntry(updated));
});

// DELETE /api/hub/:id -- remove an entry
hubRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  const row = db
    .prepare('SELECT id FROM hub_entries WHERE id = ?')
    .get(id) as { id: string } | undefined;
  if (!row) return c.json({ error: 'Hub entry not found' }, 404);
  db.prepare('DELETE FROM hub_entries WHERE id = ?').run(id);
  return c.json({ ok: true });
});
