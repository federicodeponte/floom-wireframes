import { Hono } from 'hono';
import {
  mkdirSync,
  mkdtempSync,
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
import { newAppId, newRunId, newVersionId } from '../lib/ids.js';
import { ManifestError, normalizeManifest, validateInputs } from '../services/manifest.js';
import { parseFile } from '../lib/file-parser.js';
import { buildAppImage, removeAppImage, removeAppImages } from '../services/docker.js';
import { dispatchRun, getRun } from '../services/runner.js';
import { refreshJob, removeJob } from '../services/scheduler.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { AppRecord, AppVersionRecord, Environment, NormalizedManifest, RunRecord } from '../types.js';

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
    labels: JSON.parse(row.labels || '[]') as string[],
    folder_id: row.folder_id,
    current_version: row.current_version ?? 1,
    staging_version: row.staging_version ?? null,
    source_url: row.source_url ?? null,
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
    triggered_by: row.triggered_by ?? 'manual',
    parent_run_id: row.parent_run_id ?? null,
    feedback: row.feedback ?? null,
    environment: row.environment ?? 'production',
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
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = newAppId();
  const version = 1;
  const codeDir = join(APPS_DIR, id, `v${version}`);
  mkdirSync(codeDir, { recursive: true });

  let manifestRaw: unknown;
  try {
    const extracted = await extractDeployPayload(c.req.raw, codeDir);
    manifestRaw = extracted.manifestRaw;
  } catch (err) {
    rmSync(join(APPS_DIR, id), { recursive: true, force: true });
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  let manifest: NormalizedManifest;
  try {
    manifest = normalizeManifest(manifestRaw);
  } catch (err) {
    rmSync(join(APPS_DIR, id), { recursive: true, force: true });
    const e = err as ManifestError;
    return c.json({ error: e.message, field: e.field }, 400);
  }

  db.prepare(
    `INSERT INTO apps (id, name, description, manifest, status, code_path, current_version, workspace_id)
     VALUES (?, ?, ?, ?, 'deploying', ?, ?, ?)`,
  ).run(id, manifest.name, manifest.description, JSON.stringify(manifest), codeDir, version, workspaceId);

  try {
    const { tag } = await buildAppImage(id, codeDir, manifest, version);
    db.prepare(
      `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
    ).run(tag, id);

    // Create version record
    db.prepare(
      `INSERT INTO app_versions (id, app_id, version, code_path, docker_image) VALUES (?, ?, ?, ?, ?)`,
    ).run(newVersionId(), id, version, codeDir, tag);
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

// POST /api/apps/import/github -- import an app from a public GitHub repo
// that has a `floom.json` manifest at the repo root (or at `path/` inside
// the repo for monorepos). Body:
//   { repo: "user/name", branch?: "main", path?: "subdir" }
// Registered BEFORE `POST /:id` so the static path matches first.
appsRouter.post('/import/github', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const body = (await c.req.json().catch(() => ({}))) as {
    repo?: unknown;
    branch?: unknown;
    path?: unknown;
  };

  if (typeof body.repo !== 'string' || !body.repo.trim()) {
    return c.json({ error: 'Body must include "repo" (e.g. "user/name")' }, 400);
  }

  // Accept "user/name", "github.com/user/name", or "https://github.com/user/name[.git]".
  const normalized = body.repo
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/^github\.com\//, '')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
  const match = normalized.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (!match) {
    return c.json(
      {
        error:
          'Invalid repo format. Expected "user/name", "github.com/user/name", or a full GitHub URL.',
      },
      400,
    );
  }
  const owner = match[1];
  const name = match[2];
  const branch =
    typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : 'main';

  // Optional subdirectory inside the repo (for monorepos like floom-examples).
  // Must be a relative path: no leading slash, no "..", no "\".
  let subPath = '';
  if (body.path !== undefined && body.path !== null && body.path !== '') {
    if (typeof body.path !== 'string') {
      return c.json({ error: '"path" must be a string' }, 400);
    }
    const p = body.path.trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (!p) {
      // empty after trimming: treat as root
      subPath = '';
    } else if (p.includes('\\') || p.split('/').some((seg) => seg === '..' || seg === '')) {
      return c.json(
        { error: '"path" must be a relative subdirectory (no "..", no leading/trailing slash)' },
        400,
      );
    } else if (!/^[A-Za-z0-9._\-/]+$/.test(p)) {
      return c.json(
        { error: '"path" may only contain letters, digits, dashes, underscores, dots, and slashes' },
        400,
      );
    } else {
      subPath = p;
    }
  }

  const manifestUrl = subPath
    ? `https://raw.githubusercontent.com/${owner}/${name}/${branch}/${subPath}/floom.json`
    : `https://raw.githubusercontent.com/${owner}/${name}/${branch}/floom.json`;
  const zipUrl = `https://github.com/${owner}/${name}/archive/refs/heads/${branch}.zip`;
  const sourceUrl = subPath
    ? `https://github.com/${owner}/${name}/tree/${branch}/${subPath}`
    : `https://github.com/${owner}/${name}`;

  // 10 minute ceiling for the whole import (fetch + download + docker build).
  const controller = new AbortController();
  const overallTimeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);

  try {
    // 1. Fetch floom.json
    let manifestRes: Response;
    try {
      manifestRes = await fetch(manifestUrl, { signal: controller.signal });
    } catch (err) {
      return c.json(
        { error: `Failed to fetch manifest: ${(err as Error).message}` },
        502,
      );
    }
    if (manifestRes.status === 404) {
      return c.json(
        {
          error: `No floom.json at repo root for ${owner}/${name}@${branch}. Add a floom.json manifest to the repo root to make it importable.`,
        },
        400,
      );
    }
    if (manifestRes.status === 401 || manifestRes.status === 403) {
      return c.json(
        {
          error: `Repo ${owner}/${name} is private or requires authentication. GitHub auth for private repos is not yet supported.`,
        },
        401,
      );
    }
    if (!manifestRes.ok) {
      return c.json(
        { error: `Failed to fetch manifest (HTTP ${manifestRes.status})` },
        502,
      );
    }

    let manifestRaw: unknown;
    try {
      manifestRaw = await manifestRes.json();
    } catch {
      return c.json({ error: 'floom.json is not valid JSON' }, 400);
    }

    let manifest: NormalizedManifest;
    try {
      manifest = normalizeManifest(manifestRaw);
    } catch (err) {
      const e = err as ManifestError;
      return c.json({ error: `Invalid manifest: ${e.message}`, field: e.field }, 400);
    }

    // 2. Download the repo zip
    let zipRes: Response;
    try {
      zipRes = await fetch(zipUrl, { signal: controller.signal, redirect: 'follow' });
    } catch (err) {
      return c.json(
        { error: `Failed to download repo archive: ${(err as Error).message}` },
        502,
      );
    }
    if (zipRes.status === 404) {
      return c.json(
        { error: `Repo archive not found for ${owner}/${name}@${branch}` },
        400,
      );
    }
    if (!zipRes.ok) {
      return c.json(
        { error: `Failed to download repo archive (HTTP ${zipRes.status})` },
        502,
      );
    }
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());

    // 3. Extract into a fresh app code dir
    const id = newAppId();
    const version = 1;
    const codeDir = join(APPS_DIR, id, `v${version}`);
    mkdirSync(codeDir, { recursive: true });

    try {
      // adm-zip 0.5.16 has zip slip protection built in.
      const zip = new AdmZip(zipBuf);
      if (!subPath) {
        // Simple case: whole-repo import. Extract straight into codeDir and
        // flatten the single `<repo>-<branch>/` wrapper that GitHub adds.
        zip.extractAllTo(codeDir, true);
        flattenSingleFolder(codeDir);
        ensureAppModule(codeDir);
      } else {
        // Monorepo case: extract to a sibling staging dir on the SAME
        // filesystem as codeDir (so renameSync works — /tmp and /data are
        // on different devices in some deployments), then move only the
        // subPath contents into codeDir. Keeps the build context minimal
        // and matches what a user would get from a single-app repo.
        const stagingDir = mkdtempSync(join(APPS_DIR, id, 'staging-'));
        try {
          zip.extractAllTo(stagingDir, true);
          flattenSingleFolder(stagingDir);
          const sourceDir = join(stagingDir, ...subPath.split('/'));
          if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
            throw new Error(
              `Path "${subPath}" not found in repo ${owner}/${name}@${branch}`,
            );
          }
          for (const entry of readdirSync(sourceDir)) {
            renameSync(join(sourceDir, entry), join(codeDir, entry));
          }
        } finally {
          rmSync(stagingDir, { recursive: true, force: true });
        }
        ensureAppModule(codeDir);
      }
    } catch (err) {
      rmSync(join(APPS_DIR, id), { recursive: true, force: true });
      return c.json(
        { error: `Failed to extract repo archive: ${(err as Error).message}` },
        400,
      );
    }

    // 4. Insert the app row, then build the image (same flow as POST /api/apps).
    db.prepare(
      `INSERT INTO apps (id, name, description, manifest, status, code_path, current_version, workspace_id, source_url)
       VALUES (?, ?, ?, ?, 'deploying', ?, ?, ?, ?)`,
    ).run(
      id,
      manifest.name,
      manifest.description,
      JSON.stringify(manifest),
      codeDir,
      version,
      workspaceId,
      sourceUrl,
    );

    try {
      const { tag } = await buildAppImage(id, codeDir, manifest, version);
      db.prepare(
        `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(tag, id);

      db.prepare(
        `INSERT INTO app_versions (id, app_id, version, code_path, docker_image) VALUES (?, ?, ?, ?, ?)`,
      ).run(newVersionId(), id, version, codeDir, tag);
    } catch (err) {
      const e = err as Error;
      db.prepare(
        `UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`,
      ).run(id);
      return c.json(
        { error: 'Docker build failed', detail: e.message, app_id: id },
        400,
      );
    }

    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
    return c.json(rowToApp(row), 201);
  } finally {
    clearTimeout(overallTimeout);
  }
});

// GET /api/apps -- list apps (workspace-scoped)
appsRouter.get('/', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const rows = db
    .prepare('SELECT * FROM apps WHERE workspace_id = ? ORDER BY updated_at DESC')
    .all(workspaceId) as AppRecord[];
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

// PATCH /api/apps/:id -- update app metadata (labels, folder, name, description)
appsRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    labels?: string[];
    folder_id?: string | null;
    name?: string;
    description?: string;
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.labels !== undefined) {
    if (!Array.isArray(body.labels) || !body.labels.every((l) => typeof l === 'string')) {
      return c.json({ error: 'labels must be an array of strings' }, 400);
    }
    sets.push('labels = ?');
    params.push(JSON.stringify(body.labels));
  }
  if (body.folder_id !== undefined) {
    sets.push('folder_id = ?');
    params.push(body.folder_id);
  }
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ error: 'name must be a non-empty string' }, 400);
    }
    sets.push('name = ?');
    params.push(body.name.trim());
  }
  if (body.description !== undefined) {
    if (typeof body.description !== 'string') {
      return c.json({ error: 'description must be a string' }, 400);
    }
    sets.push('description = ?');
    params.push(body.description);
  }

  if (sets.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  sets.push("updated_at = datetime('now')");
  params.push(id);

  db.prepare(`UPDATE apps SET ${sets.join(', ')} WHERE id = ?`).run(...params);

  const updated = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
  return c.json(rowToApp(updated));
});

// POST /api/apps/:id -- update app (redeploy with new code)
appsRouter.post('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as
    | AppRecord
    | undefined;
  if (!existing) return c.json({ error: 'App not found' }, 404);

  // Bump version number based on the highest existing version.
  const maxRow = db.prepare(
    'SELECT MAX(version) as max_version FROM app_versions WHERE app_id = ?',
  ).get(id) as { max_version: number | null } | undefined;
  const newVersion = ((maxRow?.max_version ?? existing.current_version) ?? 1) + 1;
  const codeDir = join(APPS_DIR, id, `v${newVersion}`);
  mkdirSync(codeDir, { recursive: true });

  let manifestRaw: unknown;
  let changeNote: string | null = null;
  try {
    const extracted = await extractDeployPayload(c.req.raw, codeDir);
    manifestRaw = extracted.manifestRaw;
    // Extract optional change_note if present in the manifest JSON wrapper.
    if (manifestRaw && typeof manifestRaw === 'object' && 'change_note' in (manifestRaw as Record<string, unknown>)) {
      changeNote = String((manifestRaw as Record<string, unknown>).change_note) || null;
    }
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
    `UPDATE apps SET name = ?, description = ?, manifest = ?, status = 'deploying', updated_at = datetime('now') WHERE id = ?`,
  ).run(manifest.name, manifest.description, JSON.stringify(manifest), id);

  try {
    // Do NOT remove old image -- keep it for rollback.
    const { tag } = await buildAppImage(id, codeDir, manifest, newVersion);
    // New deploys go to staging, not production. Production stays unchanged.
    db.prepare(
      `UPDATE apps SET staging_version = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
    ).run(newVersion, id);

    // Create version record
    db.prepare(
      `INSERT INTO app_versions (id, app_id, version, code_path, docker_image, change_note) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(newVersionId(), id, newVersion, codeDir, tag, changeNote);
  } catch (err) {
    db.prepare(`UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`).run(
      id,
    );
    rmSync(codeDir, { recursive: true, force: true });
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

  // Collect all version images before deleting DB records (CASCADE deletes app_versions too).
  const versions = db
    .prepare('SELECT docker_image FROM app_versions WHERE app_id = ?')
    .all(id) as { docker_image: string }[];
  const imageTags = versions.map((v) => v.docker_image);

  db.prepare('DELETE FROM apps WHERE id = ?').run(id);

  // Remove the entire app directory (contains all version subdirs).
  try {
    const appDir = join(APPS_DIR, id);
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  } catch {
    // best-effort filesystem cleanup
  }

  // Remove all version images.
  await removeAppImages(imageTags);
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
    parent_run_id?: string;
    feedback?: string;
    environment?: string;
  };

  // Resolve environment: only authenticated manual runs can use staging.
  const environment: Environment = body.environment === 'staging' ? 'staging' : 'production';
  if (environment === 'staging' && !row.staging_version) {
    return c.json({ error: 'No staging version available' }, 400);
  }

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

  // Parse file inputs that have `parse_to` set in the manifest.
  for (const spec of action.inputs) {
    if (spec.type !== 'file' || !spec.parse_to) continue;
    const val = inputs[spec.name];
    if (!val || typeof val !== 'object') continue;
    const fileObj = val as { filename?: string; base64?: string };
    if (!fileObj.filename || !fileObj.base64) continue;
    try {
      const buf = Buffer.from(fileObj.base64, 'base64');
      inputs[spec.name] = await parseFile(buf, fileObj.filename, spec.parse_to);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'File parsing failed';
      return c.json({ error: `Failed to parse ${spec.name}: ${msg}`, field: spec.name }, 400);
    }
  }

  // Feedback loop: inject _previous_output + _feedback when refining a parent run.
  let parentRunId: string | null = null;
  let feedbackText: string | null = null;
  if (body.parent_run_id && body.feedback) {
    const parentRun = db.prepare('SELECT * FROM runs WHERE id = ? AND app_id = ?').get(body.parent_run_id, id) as RunRecord | undefined;
    if (!parentRun) {
      return c.json({ error: 'Parent run not found' }, 404);
    }
    if (parentRun.status !== 'success') {
      return c.json({ error: 'Parent run must have status "success" to refine' }, 400);
    }
    parentRunId = body.parent_run_id;
    feedbackText = body.feedback;
    const parentOutputs = parentRun.outputs ? JSON.parse(parentRun.outputs) : {};
    inputs._previous_output = JSON.stringify(parentOutputs);
    inputs._feedback = feedbackText;
  }

  const runId = newRunId();
  db.prepare(
    `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by, parent_run_id, feedback, environment) VALUES (?, ?, ?, ?, 'pending', 'manual', ?, ?, ?)`,
  ).run(runId, id, actionName, JSON.stringify(inputs), parentRunId, feedbackText, environment);

  dispatchRun(row, manifest, runId, actionName, inputs, environment);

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

// GET /api/apps/:id/versions -- list all versions for an app
appsRouter.get('/:id/versions', (c) => {
  const id = c.req.param('id');
  const appRow = db.prepare('SELECT id FROM apps WHERE id = ?').get(id) as { id: string } | undefined;
  if (!appRow) return c.json({ error: 'App not found' }, 404);

  const rows = db
    .prepare('SELECT id, version, change_note, docker_image, created_at FROM app_versions WHERE app_id = ? ORDER BY version DESC')
    .all(id) as Pick<AppVersionRecord, 'id' | 'version' | 'change_note' | 'docker_image' | 'created_at'>[];
  return c.json(rows);
});

// POST /api/apps/:id/rollback -- rollback to a previous version
appsRouter.post('/:id/rollback', async (c) => {
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!existing) return c.json({ error: 'App not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { version?: number };
  if (typeof body.version !== 'number' || !Number.isInteger(body.version) || body.version < 1) {
    return c.json({ error: 'Body must include "version" (positive integer)' }, 400);
  }

  if (body.version === existing.current_version) {
    return c.json({ error: `App is already at version ${body.version}` }, 400);
  }

  const targetVersion = db
    .prepare('SELECT * FROM app_versions WHERE app_id = ? AND version = ?')
    .get(id, body.version) as AppVersionRecord | undefined;
  if (!targetVersion) {
    return c.json({ error: `Version ${body.version} not found for this app` }, 404);
  }

  // Update app to point to the target version's image and code path.
  db.prepare(
    `UPDATE apps SET docker_image = ?, code_path = ?, current_version = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
  ).run(targetVersion.docker_image, targetVersion.code_path, targetVersion.version, id);

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
  return c.json(rowToApp(row));
});

// POST /api/apps/:id/promote -- promote staging to production
appsRouter.post('/:id/promote', (c) => {
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord | undefined;
  if (!existing) return c.json({ error: 'App not found' }, 404);

  if (!existing.staging_version) {
    return c.json({ error: 'No staging version to promote' }, 400);
  }

  const stagingVer = db
    .prepare('SELECT * FROM app_versions WHERE app_id = ? AND version = ?')
    .get(id, existing.staging_version) as AppVersionRecord | undefined;
  if (!stagingVer) {
    return c.json({ error: `Staging version ${existing.staging_version} record not found` }, 404);
  }

  // Promote: set current_version to staging, update docker_image + code_path, clear staging.
  db.prepare(
    `UPDATE apps SET current_version = ?, docker_image = ?, code_path = ?, staging_version = NULL, updated_at = datetime('now') WHERE id = ?`,
  ).run(stagingVer.version, stagingVer.docker_image, stagingVer.code_path, id);

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
  return c.json(rowToApp(row));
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
