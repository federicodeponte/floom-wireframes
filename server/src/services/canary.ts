import { existsSync } from 'node:fs';
import Docker from 'dockerode';
import { db } from '../db.js';
import { dispatchRun, getRun } from './runner.js';
import { healApp } from './image-heal.js';
import { newRunId } from '../lib/ids.js';
import { normalizeManifest } from './manifest.js';
import type { AppRecord, NormalizedManifest } from '../types.js';

/**
 * Deep health check: runs one known-good "canary" app end-to-end and
 * reports whether the container exited cleanly with non-empty output.
 *
 * Why: the existing /api/health endpoint only pings the DB, Docker daemon,
 * and disk. On 2026-04-10 that let us serve 200 OK for ~18 hours while
 * every user app image had been wiped by a stray `docker image prune -a`.
 * A canary that actually dispatches a run surfaces the same failure on
 * the first poll.
 */

export interface CanaryResult {
  ok: boolean;
  appId: string | null;
  appName: string | null;
  runId: string | null;
  status: 'success' | 'error' | 'timeout' | 'no-canary' | 'dispatch-error';
  durationMs: number | null;
  outputSize: number;
  error: string | null;
  checkedAt: string;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const RUN_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 500;

let cached: CanaryResult | null = null;
let inFlight: Promise<CanaryResult> | null = null;

function makeResult(partial: Partial<CanaryResult>): CanaryResult {
  return {
    ok: false,
    appId: null,
    appName: null,
    runId: null,
    status: 'no-canary',
    durationMs: null,
    outputSize: 0,
    error: null,
    checkedAt: new Date().toISOString(),
    ...partial,
  };
}

/**
 * Pick the canary app. Priority:
 *   1. HEALTH_CANARY_APP_ID env var, if that app still exists
 *   2. The first active app whose manifest has an action where every input
 *      is optional (or has a default / synthesizable value). Prefer apps
 *      with names containing "qr", "url", "converter", or "counter" so we
 *      pick something trivial to run.
 */
export function pickCanaryApp(): AppRecord | null {
  const envId = process.env.HEALTH_CANARY_APP_ID;
  if (envId) {
    const row = db
      .prepare(`SELECT * FROM apps WHERE id = ? AND status = 'active'`)
      .get(envId) as AppRecord | undefined;
    if (row) return row;
    console.warn(`[canary] HEALTH_CANARY_APP_ID=${envId} not found or not active; falling back`);
  }

  // Score every active app. Lower score = simpler = better canary.
  const rows = db
    .prepare(`SELECT * FROM apps WHERE status = 'active' AND docker_image IS NOT NULL`)
    .all() as AppRecord[];

  let best: { row: AppRecord; score: number } | null = null;
  const preferredHints = ['qr', 'url shortener', 'converter', 'counter', 'visit', 'unit'];

  for (const row of rows) {
    let manifest: NormalizedManifest;
    try {
      manifest = normalizeManifest(JSON.parse(row.manifest));
    } catch {
      continue;
    }
    const actionNames = Object.keys(manifest.actions);
    if (actionNames.length === 0) continue;
    const actionName = actionNames.includes('run') ? 'run' : actionNames[0];
    const action = manifest.actions[actionName];

    // Skip anything that needs a file input or secret (secrets can be
    // missing on a fresh instance, which would make the canary flap).
    const needsFile = action.inputs.some((i) => i.type === 'file' && i.required);
    if (needsFile) continue;
    if ((manifest.secrets_needed || []).length > 0) continue;

    let score = action.inputs.length;
    const nameLower = row.name.toLowerCase();
    if (preferredHints.some((h) => nameLower.includes(h))) score -= 10;
    if (best === null || score < best.score) best = { row, score };
  }

  return best ? best.row : null;
}

function synthInput(type: string, label: string, defaultVal: unknown): unknown {
  if (defaultVal !== undefined) return defaultVal;
  switch (type) {
    case 'url':
      return 'https://example.com';
    case 'number':
      return 1;
    case 'boolean':
      return false;
    case 'date':
      return new Date().toISOString().slice(0, 10);
    case 'textarea':
      return 'canary\nhealth\ncheck';
    case 'text':
    default: {
      const l = label.toLowerCase();
      if (l.includes('email')) return 'canary@floom.dev';
      if (l.includes('name')) return 'canary';
      return 'canary health check';
    }
  }
}

async function waitForRunToFinish(
  runId: string,
  timeoutMs: number,
): Promise<'success' | 'error' | 'timeout' | 'polling-timeout'> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const row = getRun(runId);
    if (row && (row.status === 'success' || row.status === 'error' || row.status === 'timeout')) {
      return row.status;
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return 'polling-timeout';
}

/**
 * Actually run the canary. Caller should usually use getCanaryResult()
 * which handles caching and in-flight deduplication.
 */
async function runCanary(): Promise<CanaryResult> {
  const app = pickCanaryApp();
  if (!app) {
    return makeResult({
      ok: false,
      status: 'no-canary',
      error: 'no suitable canary app found (all active apps require files or secrets)',
    });
  }

  // If the canary's own image is missing, try to heal it right here. This
  // turns the canary into both a detector AND a fix: the first deep health
  // check after a prune incident will rebuild the canary app's image.
  const docker = new Docker();
  let imageOk = true;
  try {
    await docker.getImage(app.docker_image || '').inspect();
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) {
      imageOk = false;
    }
  }
  if (!imageOk) {
    console.warn(
      `[canary] canary ${app.name} image ${app.docker_image} missing; healing before run`,
    );
    const heal = await healApp(app.id);
    if (heal.outcome !== 'healed' && heal.outcome !== 'present') {
      return makeResult({
        ok: false,
        appId: app.id,
        appName: app.name,
        status: 'error',
        error: `canary image missing and heal failed: ${heal.reason}`,
      });
    }
  }

  let manifest: NormalizedManifest;
  try {
    manifest = normalizeManifest(JSON.parse(app.manifest));
  } catch (err) {
    return makeResult({
      ok: false,
      appId: app.id,
      appName: app.name,
      status: 'error',
      error: `canary manifest parse failed: ${(err as Error).message}`,
    });
  }

  const actionNames = Object.keys(manifest.actions);
  const actionName = actionNames.includes('run') ? 'run' : actionNames[0];
  const action = manifest.actions[actionName];

  const inputs: Record<string, unknown> = {};
  for (const spec of action.inputs) {
    const v = synthInput(spec.type, spec.label || spec.name, spec.default);
    if (v !== undefined) inputs[spec.name] = v;
  }

  // Verify code_path exists -- if not, dispatch will crash inside the worker.
  // (Unlikely unless someone nuked /data/apps, but better to fail clearly.)
  if (!existsSync(app.code_path)) {
    return makeResult({
      ok: false,
      appId: app.id,
      appName: app.name,
      status: 'error',
      error: `canary code_path ${app.code_path} missing on disk`,
    });
  }

  const runId = newRunId();
  db.prepare(
    `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by, environment)
     VALUES (?, ?, ?, ?, 'pending', 'api', 'production')`,
  ).run(runId, app.id, actionName, JSON.stringify(inputs));

  try {
    dispatchRun(app, manifest, runId, actionName, inputs, 'production');
  } catch (err) {
    return makeResult({
      ok: false,
      appId: app.id,
      appName: app.name,
      runId,
      status: 'dispatch-error',
      error: (err as Error).message,
    });
  }

  const finalStatus = await waitForRunToFinish(runId, RUN_TIMEOUT_MS);
  const finalRow = getRun(runId);
  const outputs = finalRow?.outputs ? JSON.parse(finalRow.outputs) : null;
  const outputSize = outputs ? JSON.stringify(outputs).length : 0;
  const duration = finalRow?.duration_ms ?? null;

  if (finalStatus === 'success') {
    // Treat an empty output as a silent failure -- the whole point of the
    // canary is to catch "dispatch OK but container produced nothing".
    if (!outputs || outputSize < 20) {
      return makeResult({
        ok: false,
        appId: app.id,
        appName: app.name,
        runId,
        status: 'error',
        durationMs: duration,
        outputSize,
        error: `run succeeded but output is empty or trivial (${outputSize} bytes)`,
      });
    }
    return makeResult({
      ok: true,
      appId: app.id,
      appName: app.name,
      runId,
      status: 'success',
      durationMs: duration,
      outputSize,
    });
  }

  return makeResult({
    ok: false,
    appId: app.id,
    appName: app.name,
    runId,
    status: finalStatus === 'polling-timeout' ? 'timeout' : finalStatus,
    durationMs: duration,
    outputSize,
    error: finalRow?.error ?? `canary run ended with status ${finalStatus}`,
  });
}

/**
 * Get the canary result, using the 5-minute cache. Multiple concurrent
 * callers share a single in-flight run.
 */
export async function getCanaryResult(force = false): Promise<CanaryResult> {
  if (!force && cached) {
    const age = Date.now() - new Date(cached.checkedAt).getTime();
    if (age < CACHE_TTL_MS) return cached;
  }
  if (inFlight) return inFlight;

  inFlight = runCanary()
    .then((result) => {
      cached = result;
      return result;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/**
 * Get the most recently cached canary result without triggering a run.
 * Used by the shallow /api/health endpoint to surface the deep signal.
 */
export function getCachedCanary(): CanaryResult | null {
  return cached;
}
