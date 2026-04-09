import { Hono } from 'hono';
import {
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import AdmZip from 'adm-zip';
import { db, APPS_DIR } from '../db.js';
import { newAppId, newRunId } from '../lib/ids.js';
import { ManifestError, normalizeManifest, validateInputs } from '../services/manifest.js';
import { buildAppImage, removeAppImage } from '../services/docker.js';
import { dispatchRun, getRun } from '../services/runner.js';
import { refreshJob, removeJob } from '../services/scheduler.js';
import type { AppRecord, NormalizedManifest, RunRecord } from '../types.js';

export const appsRouter = new Hono();

function rowToApp(row: AppRecord): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    manifest: JSON.parse(row.manifest) as NormalizedManifest,
    status: row.status,
    docker_image: row.docker_image,
    published_slug: row.published_slug,
    public_access: row.public_access,
    webhook_enabled: row.webhook_enabled,
    webhook_token_prefix: row.webhook_token_prefix,
    schedule: row.schedule,
    schedule_enabled: row.schedule_enabled,
    schedule_action: row.schedule_action,
    schedule_inputs: row.schedule_inputs ? JSON.parse(row.schedule_inputs) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToRun(row: RunRecord): Record<string, unknown> {
  return {
    id: row.id,
    app_id: row.app_id,
    action: row.action,
    inputs: row.inputs ? JSON.parse(row.inputs) : null,
    outputs: row.outputs ? JSON.parse(row.outputs) : null,
    logs: row.logs,
    status: row.status,
    error: row.error,
    error_type: row.error_type,
    duration_ms: row.duration_ms,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

/**
 * Extract the posted payload into a code directory. Handles two shapes:
 *  - multipart/form-data with a `code` file (zip) + a `manifest` string
 *  - application/json with `{code: string, manifest: object}` for single-file apps
 *
 * Returns { manifestRaw, codeDir } on success; throws on failure.
 */
async function extractDeployPayload(
  req: Request,
  codeDir: string,
): Promise<{ manifestRaw: unknown }> {
  const contentType = req.headers.get('content-type') || '';

  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData();
    const codeField = form.get('code');
    const manifestField = form.get('manifest');
    if (!codeField || !manifestField) {
      throw new ManifestError('multipart body must include `code` and `manifest` fields');
    }

    let manifestRaw: unknown;
    if (typeof manifestField === 'string') {
      try {
        manifestRaw = JSON.parse(manifestField);
      } catch (err) {
        throw new ManifestError('`manifest` field is not valid JSON');
      }
    } else {
      // manifest uploaded as a file
      const text = await manifestField.text();
      try {
        manifestRaw = JSON.parse(text);
      } catch {
        throw new ManifestError('`manifest` file is not valid JSON');
      }
    }

    if (typeof codeField === 'string') {
      // single-file code in a text field
      writeFileSync(join(codeDir, 'app.py'), codeField);
    } else {
      // assume zip
      const buffer = Buffer.from(await codeField.arrayBuffer());
      const zip = new AdmZip(buffer);
      zip.extractAllTo(codeDir, true);
      // If the zip contained a top-level single folder, flatten it.
      flattenSingleFolder(codeDir);
      // Ensure there's an importable `app` module.
      ensureAppModule(codeDir);
    }

    return { manifestRaw };
  }

  // JSON body: { code: string, manifest: object }
  const body = (await req.json()) as { code?: string; manifest?: unknown };
  if (typeof body.code !== 'string') {
    throw new ManifestError('JSON body must include `code` (string)');
  }
  if (!body.manifest) {
    throw new ManifestError('JSON body must include `manifest` (object)');
  }
  writeFileSync(join(codeDir, 'app.py'), body.code);
  return { manifestRaw: body.manifest };
}

/**
 * If the extracted zip contains exactly one directory at its root, move its
 * contents up so the code dir has app.py / requirements.txt at the top level.
 */
function flattenSingleFolder(dir: string): void {
  const entries = readdirSync(dir);
  if (entries.length !== 1) return;
  const sub = join(dir, entries[0]);
  if (!statSync(sub).isDirectory()) return;
  const subEntries = readdirSync(sub);
  for (const name of subEntries) {
    renameSync(join(sub, name), join(dir, name));
  }
  try {
    rmSync(sub, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

/**
 * Make sure the extracted code dir has something we can import as `app`.
 * If there's no app.py and no app/ package, and there's a main.py, rename it.
 */
function ensureAppModule(dir: string): void {
  if (existsSync(join(dir, 'app.py'))) return;
  if (existsSync(join(dir, 'app', '__init__.py'))) return;
  if (existsSync(join(dir, 'main.py'))) {
    renameSync(join(dir, 'main.py'), join(dir, 'app.py'));
    return;
  }
  // We leave it alone; the build will fail later with a clearer message.
}

// POST /api/apps -- deploy new app
appsRouter.post('/', async (c) => {
  const id = newAppId();
  const codeDir = join(APPS_DIR, id);
  mkdirSync(codeDir, { recursive: true });

  let manifestRaw: unknown;
  try {
    const extracted = await extractDeployPayload(c.req.raw, codeDir);
    manifestRaw = extracted.manifestRaw;
  } catch (err) {
    rmSync(codeDir, { recursive: true, force: true });
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  let manifest: NormalizedManifest;
  try {
    manifest = normalizeManifest(manifestRaw);
  } catch (err) {
    rmSync(codeDir, { recursive: true, force: true });
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  db.prepare(
    `INSERT INTO apps (id, name, description, manifest, status, code_path)
     VALUES (?, ?, ?, ?, 'deploying', ?)`,
  ).run(id, manifest.name, manifest.description, JSON.stringify(manifest), codeDir);

  try {
    const { tag } = await buildAppImage(id, codeDir, manifest);
    db.prepare(
      `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
    ).run(tag, id);
  } catch (err) {
    const e = err as Error;
    db.prepare(`UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`).run(
      id,
    );
    return c.json(
      {
        error: 'Docker build failed',
        detail: e.message,
        app_id: id,
      },
      400,
    );
  }

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
  return c.json(rowToApp(row), 201);
});

// GET /api/apps -- list apps
appsRouter.get('/', (c) => {
  const rows = db
    .prepare('SELECT * FROM apps ORDER BY updated_at DESC')
    .all() as AppRecord[];
  return c.json(rows.map(rowToApp));
});

// GET /api/apps/:id -- single app
appsRouter.get('/:id', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);
  // Attach run count for convenience.
  const { count } = db
    .prepare('SELECT COUNT(*) as count FROM runs WHERE app_id = ?')
    .get(id) as { count: number };
  return c.json({ ...rowToApp(row), run_count: count });
});

// POST /api/apps/:id -- update app (redeploy with new code)
appsRouter.post('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as
    | AppRecord
    | undefined;
  if (!existing) return c.json({ error: 'App not found' }, 404);

  // Clear the code dir and rewrite it.
  const codeDir = existing.code_path;
  rmSync(codeDir, { recursive: true, force: true });
  mkdirSync(codeDir, { recursive: true });

  let manifestRaw: unknown;
  try {
    const extracted = await extractDeployPayload(c.req.raw, codeDir);
    manifestRaw = extracted.manifestRaw;
  } catch (err) {
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  let manifest: NormalizedManifest;
  try {
    manifest = normalizeManifest(manifestRaw);
  } catch (err) {
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  db.prepare(
    `UPDATE apps SET name = ?, description = ?, manifest = ?, status = 'deploying', updated_at = datetime('now') WHERE id = ?`,
  ).run(manifest.name, manifest.description, JSON.stringify(manifest), id);

  try {
    await removeAppImage(id);
    const { tag } = await buildAppImage(id, codeDir, manifest);
    db.prepare(
      `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
    ).run(tag, id);
  } catch (err) {
    db.prepare(`UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`).run(
      id,
    );
    const e = err as Error;
    return c.json({ error: 'Docker build failed', detail: e.message }, 400);
  }

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
  return c.json(rowToApp(row));
});

// DELETE /api/apps/:id -- remove app
appsRouter.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  db.prepare('DELETE FROM apps WHERE id = ?').run(id);
  try {
    if (existsSync(row.code_path)) rmSync(row.code_path, { recursive: true, force: true });
  } catch {
    // best-effort filesystem cleanup
  }
  await removeAppImage(id);
  return c.json({ ok: true });
});

// POST /api/apps/:id/run -- run an action
appsRouter.post('/:id/run', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);
  if (row.status !== 'active') {
    return c.json({ error: `App is ${row.status}, cannot run` }, 400);
  }

  const manifest = JSON.parse(row.manifest) as NormalizedManifest;

  const body = (await c.req.json().catch(() => ({}))) as {
    action?: string;
    inputs?: Record<string, unknown>;
  };

  // Default action: `run` for backwards compat, else the only action if there's
  // exactly one, else error.
  const actionNames = Object.keys(manifest.actions);
  let actionName = body.action;
  if (!actionName) {
    if (manifest.actions.run) actionName = 'run';
    else if (actionNames.length === 1) actionName = actionNames[0];
    else
      return c.json(
        {
          error: `Missing "action". Available: ${actionNames.join(', ')}`,
          error_type: 'invalid_action',
        },
        400,
      );
  }

  const action = manifest.actions[actionName];
  if (!action) {
    return c.json(
      {
        error: `Action "${actionName}" not found. Available: ${actionNames.join(', ')}`,
        error_type: 'invalid_action',
      },
      400,
    );
  }

  let inputs: Record<string, unknown>;
  try {
    inputs = validateInputs(action, body.inputs ?? {});
  } catch (err) {
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  const runId = newRunId();
  db.prepare(
    `INSERT INTO runs (id, app_id, action, inputs, status) VALUES (?, ?, ?, ?, 'pending')`,
  ).run(runId, id, actionName, JSON.stringify(inputs));

  dispatchRun(row, manifest, runId, actionName, inputs);

  const runRow = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRecord;
  return c.json(rowToRun(runRow), 202);
});

// GET /api/apps/:id/runs -- list runs for an app
appsRouter.get('/:id/runs', (c) => {
  const id = c.req.param('id');
  const limit = Math.min(Number(c.req.query('limit') || 50), 200);
  const rows = db
    .prepare('SELECT * FROM runs WHERE app_id = ? ORDER BY started_at DESC LIMIT ?')
    .all(id, limit) as RunRecord[];
  return c.json(rows.map(rowToRun));
});

// GET /api/apps/:id/runs/:runId -- get one run (poll)
appsRouter.get('/:id/runs/:runId', (c) => {
  const runId = c.req.param('runId');
  const row = getRun(runId);
  if (!row) return c.json({ error: 'Run not found' }, 404);
  return c.json(rowToRun(row));
});

// POST /api/apps/:id/publish -- generate slug, set public_access=1
appsRouter.post('/:id/publish', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  let slug = row.published_slug;
  if (!slug) {
    // Generate kebab-case slug from app name + 6 random chars
    const base = row.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30);
    const rand = Array.from({ length: 6 }, () =>
      '23456789abcdefghjkmnpqrstuvwxyz'[Math.floor(Math.random() * 30)],
    ).join('');
    slug = `${base}-${rand}`;
    db.prepare(
      `UPDATE apps SET published_slug = ?, public_access = 1, updated_at = datetime('now') WHERE id = ?`,
    ).run(slug, id);
  } else {
    db.prepare(
      `UPDATE apps SET public_access = 1, updated_at = datetime('now') WHERE id = ?`,
    ).run(id);
  }

  return c.json({ slug, url: `/p/${slug}` });
});

// POST /api/apps/:id/unpublish -- set public_access=0, keep slug reserved
appsRouter.post('/:id/unpublish', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  db.prepare(
    `UPDATE apps SET public_access = 0, updated_at = datetime('now') WHERE id = ?`,
  ).run(id);

  return c.json({ ok: true });
});

// POST /api/apps/:id/webhook -- enable webhook / regenerate token
appsRouter.post('/:id/webhook', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  // Generate token: "floom_wh_" + 48 random hex chars
  const rawHex = randomBytes(24).toString('hex'); // 24 bytes = 48 hex chars
  const token = `floom_wh_${rawHex}`;
  const hash = createHash('sha256').update(token).digest('hex');
  const prefix = token.slice(0, 17); // "floom_wh_" (9) + first 8 hex chars

  db.prepare(
    `UPDATE apps SET webhook_enabled = 1, webhook_token_hash = ?, webhook_token_prefix = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(hash, prefix, id);

  return c.json({
    token,
    prefix,
    endpoint: `/api/hooks/${encodeURIComponent(id)}/${token}`,
  });
});

// DELETE /api/apps/:id/webhook -- disable webhook
appsRouter.delete('/:id/webhook', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  db.prepare(
    `UPDATE apps SET webhook_enabled = 0, webhook_token_hash = NULL, webhook_token_prefix = NULL, updated_at = datetime('now') WHERE id = ?`,
  ).run(id);

  return c.json({ ok: true });
});

// POST /api/apps/:id/schedule -- set or update cron schedule
appsRouter.post('/:id/schedule', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    schedule?: string;
    action?: string;
    inputs?: Record<string, unknown>;
    enabled?: boolean;
  };

  if (!body.schedule || typeof body.schedule !== 'string') {
    return c.json({ error: 'Missing or invalid "schedule" (5-field cron expression)' }, 400);
  }

  // Validate cron expression using node-cron.
  const { default: cronLib } = await import('node-cron');
  if (!cronLib.validate(body.schedule)) {
    return c.json({ error: `Invalid cron expression: "${body.schedule}"` }, 400);
  }

  // Validate action exists in manifest if provided.
  if (body.action) {
    const manifest = JSON.parse(row.manifest) as NormalizedManifest;
    if (!manifest.actions[body.action]) {
      const available = Object.keys(manifest.actions).join(', ');
      return c.json(
        { error: `Action "${body.action}" not found. Available: ${available}` },
        400,
      );
    }
  }

  const enabled = body.enabled !== false ? 1 : 0;
  const inputsJson = body.inputs ? JSON.stringify(body.inputs) : null;

  db.prepare(
    `UPDATE apps SET schedule = ?, schedule_enabled = ?, schedule_action = ?, schedule_inputs = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(body.schedule, enabled, body.action || null, inputsJson, id);

  refreshJob(id);

  return c.json({
    schedule: body.schedule,
    action: body.action || null,
    inputs: body.inputs || null,
    enabled: enabled === 1,
  });
});

// DELETE /api/apps/:id/schedule -- disable and remove schedule
appsRouter.delete('/:id/schedule', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  db.prepare(
    `UPDATE apps SET schedule_enabled = 0, updated_at = datetime('now') WHERE id = ?`,
  ).run(id);

  removeJob(id);

  return c.json({ ok: true });
});
