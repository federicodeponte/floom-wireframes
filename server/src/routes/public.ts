import { Hono } from 'hono';
import { db } from '../db.js';
import { newAppId, newRunId, newVersionId } from '../lib/ids.js';
import { getStream } from '../lib/log-stream.js';
import { readSessionCookie, verifySession } from '../lib/auth.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import { ManifestError, validateInputs } from '../services/manifest.js';
import { dispatchRun, getRun } from '../services/runner.js';
import { buildAppDocs } from '../lib/app-docs.js';
import type { AppRecord, NormalizedManifest, RunRecord } from '../types.js';

export const publicRouter = new Hono();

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
    triggered_by: row.triggered_by ?? 'published',
    parent_run_id: row.parent_run_id ?? null,
    feedback: row.feedback ?? null,
  };
}

// GET /api/public/:slug -- returns sanitized app details (no code, no secrets)
publicRouter.get('/:slug', (c) => {
  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  const manifest = JSON.parse(row.manifest) as NormalizedManifest;

  return c.json({
    id: row.id,
    name: row.name,
    description: row.description,
    manifest: {
      name: manifest.name,
      description: manifest.description,
      actions: manifest.actions,
      manifest_version: manifest.manifest_version,
    },
    status: row.status,
    published_slug: row.published_slug,
  });
});

// GET /api/public/:slug/docs -- auto-generated API docs for a published app (no auth)
publicRouter.get('/:slug/docs', (c) => {
  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  return c.json(buildAppDocs(row, { isPublic: true }));
});

// POST /api/public/:slug/run -- run an action on a published app (no auth)
publicRouter.post('/:slug/run', async (c) => {
  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);
  if (row.status !== 'active') {
    return c.json({ error: `App is ${row.status}, cannot run` }, 400);
  }

  // Rate limit: max 10 runs per hour per app via public route
  const recentCount = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM runs WHERE app_id = ? AND triggered_by = 'published' AND started_at > datetime('now', '-1 hour')",
    )
    .get(row.id) as { cnt: number };
  if (recentCount.cnt >= 10) {
    return c.json({ error: 'Rate limit: max 10 public runs per hour' }, 429);
  }

  const manifest = JSON.parse(row.manifest) as NormalizedManifest;

  const body = (await c.req.json().catch(() => ({}))) as {
    action?: string;
    inputs?: Record<string, unknown>;
    parent_run_id?: string;
    feedback?: string;
  };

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

  // Feedback loop: inject _previous_output + _feedback when refining a parent run.
  let parentRunId: string | null = null;
  let feedbackText: string | null = null;
  if (body.parent_run_id && body.feedback) {
    const parentRun = db.prepare('SELECT * FROM runs WHERE id = ? AND app_id = ?').get(body.parent_run_id, row.id) as RunRecord | undefined;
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
    `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by, parent_run_id, feedback) VALUES (?, ?, ?, ?, 'pending', 'published', ?, ?)`,
  ).run(runId, row.id, actionName, JSON.stringify(inputs), parentRunId, feedbackText);

  dispatchRun(row, manifest, runId, actionName, inputs);

  const runRow = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRecord;
  return c.json(rowToRun(runRow), 202);
});

// GET /api/public/:slug/runs/:runId -- poll run status (public runs only)
publicRouter.get('/:slug/runs/:runId', (c) => {
  const slug = c.req.param('slug');
  const runId = c.req.param('runId');

  // Verify the app is still public
  const app = db
    .prepare('SELECT id FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as { id: string } | undefined;
  if (!app) return c.json({ error: 'App not found' }, 404);

  const row = getRun(runId);
  if (!row) return c.json({ error: 'Run not found' }, 404);

  // Only expose runs triggered via the public route
  if (row.triggered_by !== 'published' || row.app_id !== app.id) {
    return c.json({ error: 'Run not found' }, 404);
  }

  return c.json(rowToRun(row));
});

// GET /api/public/:slug/runs/:runId/stream -- SSE stream for public (published) runs
publicRouter.get('/:slug/runs/:runId/stream', (c) => {
  const slug = c.req.param('slug');
  const runId = c.req.param('runId');

  // Verify the app is public
  const app = db
    .prepare('SELECT id FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as { id: string } | undefined;
  if (!app) return c.json({ error: 'App not found' }, 404);

  // Verify the run belongs to this app and was triggered via the public route
  const run = db
    .prepare('SELECT id, status, app_id, triggered_by FROM runs WHERE id = ?')
    .get(runId) as Pick<RunRecord, 'id' | 'status' | 'app_id' | 'triggered_by'> | undefined;
  if (!run || run.app_id !== app.id || run.triggered_by !== 'published') {
    return c.json({ error: 'Run not found' }, 404);
  }

  // If already finished, return final logs as a batch (not SSE)
  if (run.status === 'success' || run.status === 'error' || run.status === 'timeout') {
    const logStream = getStream(runId);
    const lines = logStream ? logStream.getLines() : [];
    return c.json({ finished: true, lines });
  }

  // Stream SSE
  const stream = getStream(runId);
  if (!stream) {
    return c.json({ finished: false, lines: [] });
  }

  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        const send = (event: string, data: string) => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`));
        };

        // Replay existing lines
        for (const entry of stream.getLines()) {
          send('log', JSON.stringify(entry));
        }

        // Send new lines as they arrive
        const unsub = stream.onLine((entry) => {
          try {
            send('log', JSON.stringify(entry));
          } catch {
            unsub();
          }
        });

        // When run finishes, send done event and close
        const unsubFinish = stream.onFinish(() => {
          try {
            send('done', JSON.stringify({ finished: true }));
            controller.close();
          } catch {
            // already closed
          }
          unsub();
          unsubFinish();
        });

        // If stream already finished by now (race condition)
        if (stream.isFinished()) {
          try {
            send('done', JSON.stringify({ finished: true }));
            controller.close();
          } catch {
            // already closed
          }
          unsub();
          unsubFinish();
        }
      },
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    },
  );
});

// POST /api/public/:slug/clone -- clone a published app into the user's workspace (auth required)
publicRouter.post('/:slug/clone', (c) => {
  // Require auth
  const session = readSessionCookie(c.req.header('cookie'));
  if (!verifySession(session)) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const slug = c.req.param('slug');
  const row = db
    .prepare('SELECT * FROM apps WHERE published_slug = ? AND public_access = 1')
    .get(slug) as AppRecord | undefined;
  if (!row) return c.json({ error: 'App not found' }, 404);

  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const appId = newAppId();
  const versionId = newVersionId();

  db.prepare(
    `INSERT INTO apps (id, name, description, manifest, status, docker_image, code_path, current_version, workspace_id, source_url, labels)
     VALUES (?, ?, ?, ?, 'active', ?, ?, 1, ?, ?, '[]')`,
  ).run(
    appId,
    row.name,
    row.description,
    row.manifest,
    row.docker_image,
    row.code_path,
    workspaceId,
    row.source_url,
  );

  // Create a version record pointing at the same Docker image (no rebuild)
  if (row.docker_image) {
    db.prepare(
      `INSERT INTO app_versions (id, app_id, version, code_path, docker_image, change_note)
       VALUES (?, ?, 1, ?, ?, 'Cloned from published app')`,
    ).run(versionId, appId, row.code_path, row.docker_image);
  }

  // Return the new app
  const manifest = JSON.parse(row.manifest) as NormalizedManifest;
  return c.json({
    id: appId,
    name: row.name,
    description: row.description,
    manifest,
    status: 'active',
    docker_image: row.docker_image,
    published_slug: null,
    public_access: 0,
    labels: [],
    folder_id: null,
    current_version: 1,
    staging_version: null,
    source_url: row.source_url,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, 201);
});
