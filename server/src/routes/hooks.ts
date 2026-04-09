import { Hono } from 'hono';
import { createHash, timingSafeEqual } from 'node:crypto';
import { db } from '../db.js';
import { newRunId } from '../lib/ids.js';
import { ManifestError, validateInputs } from '../services/manifest.js';
import { dispatchRun, getRun } from '../services/runner.js';
import type { AppRecord, NormalizedManifest, RunRecord } from '../types.js';

export const hooksRouter = new Hono();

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
    triggered_by: row.triggered_by ?? 'webhook',
  };
}

/**
 * Constant-time token verification.
 * Hashes the incoming token with SHA-256 and compares to the stored hash
 * using crypto.timingSafeEqual to prevent timing attacks.
 */
function verifyToken(token: string, storedHash: string): boolean {
  const incomingHash = createHash('sha256').update(token).digest();
  const storedBuf = Buffer.from(storedHash, 'hex');
  if (incomingHash.length !== storedBuf.length) return false;
  return timingSafeEqual(incomingHash, storedBuf);
}

/**
 * Poll for a run to complete, up to `maxWaitMs`. Returns the finished run
 * or the latest state if the timeout is reached.
 */
function waitForRun(runId: string, maxWaitMs: number): RunRecord | undefined {
  const deadline = Date.now() + maxWaitMs;
  const POLL_INTERVAL = 500;
  while (Date.now() < deadline) {
    const row = getRun(runId);
    if (!row) return undefined;
    if (row.status !== 'pending' && row.status !== 'running') return row;
    // Synchronous sleep (blocking, but acceptable for a webhook wait path)
    const remaining = deadline - Date.now();
    const sleepMs = Math.min(POLL_INTERVAL, remaining);
    if (sleepMs <= 0) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
  }
  return getRun(runId);
}

// POST /api/hooks/:appId/:token -- trigger a run via webhook
hooksRouter.post('/:appId/:token', async (c) => {
  const appId = c.req.param('appId');
  const token = c.req.param('token');

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as AppRecord | undefined;
  if (!row) return c.json({ error: 'Not found' }, 404);

  if (!row.webhook_enabled || !row.webhook_token_hash) {
    return c.json({ error: 'Not found' }, 404);
  }

  if (!verifyToken(token, row.webhook_token_hash)) {
    return c.json({ error: 'Invalid token' }, 401);
  }

  if (row.status !== 'active') {
    return c.json({ error: `App is ${row.status}, cannot run` }, 400);
  }

  // Rate limit: max 10 webhook runs per hour per app
  const recentCount = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM runs WHERE app_id = ? AND triggered_by = 'webhook' AND started_at > datetime('now', '-1 hour')",
    )
    .get(row.id) as { cnt: number };
  if (recentCount.cnt >= 10) {
    return c.json({ error: 'Rate limit: max 10 webhook runs per hour' }, 429);
  }

  const manifest = JSON.parse(row.manifest) as NormalizedManifest;

  const body = (await c.req.json().catch(() => ({}))) as {
    action?: string;
    inputs?: Record<string, unknown>;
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

  const runId = newRunId();
  db.prepare(
    `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by) VALUES (?, ?, ?, ?, 'pending', 'webhook')`,
  ).run(runId, row.id, actionName, JSON.stringify(inputs));

  dispatchRun(row, manifest, runId, actionName, inputs);

  // If ?wait=N is provided, poll for the result synchronously (max 30s)
  const waitParam = c.req.query('wait');
  if (waitParam) {
    const waitSec = Math.min(Math.max(parseInt(waitParam, 10) || 0, 0), 30);
    if (waitSec > 0) {
      const finished = waitForRun(runId, waitSec * 1000);
      if (finished) return c.json(rowToRun(finished));
    }
  }

  const runRow = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRecord;
  return c.json(rowToRun(runRow), 202);
});

// GET /api/hooks/:appId/:token/schema -- return the app manifest for integrators
hooksRouter.get('/:appId/:token/schema', (c) => {
  const appId = c.req.param('appId');
  const token = c.req.param('token');

  const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as AppRecord | undefined;
  if (!row) return c.json({ error: 'Not found' }, 404);

  if (!row.webhook_enabled || !row.webhook_token_hash) {
    return c.json({ error: 'Not found' }, 404);
  }

  if (!verifyToken(token, row.webhook_token_hash)) {
    return c.json({ error: 'Invalid token' }, 401);
  }

  const manifest = JSON.parse(row.manifest) as NormalizedManifest;

  return c.json({
    name: manifest.name,
    description: manifest.description,
    actions: manifest.actions,
    manifest_version: manifest.manifest_version,
  });
});
