import { Hono } from 'hono';
import { db } from '../db.js';
import { newHubEntryId } from '../lib/ids.js';
import type { HubEntryRecord } from '../types.js';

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
    // Optional live demo link. Coerce nulls to '' so the client can treat empty as "no try button".
    try_url: row.try_url ?? '',
  };
}

// GET /api/hub -- list hub entries. Featured first, then newest. Optional
// ?category= filter. Public (no auth).
hubRouter.get('/', (c) => {
  const category = c.req.query('category');
  let rows: HubEntryRecord[];
  if (category) {
    rows = db
      .prepare(
        'SELECT * FROM hub_entries WHERE category = ? ORDER BY featured DESC, created_at DESC',
      )
      .all(category) as HubEntryRecord[];
  } else {
    rows = db
      .prepare('SELECT * FROM hub_entries ORDER BY featured DESC, created_at DESC')
      .all() as HubEntryRecord[];
  }
  return c.json(rows.map(rowToEntry));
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
  return c.json(rowToEntry(row), 201);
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
