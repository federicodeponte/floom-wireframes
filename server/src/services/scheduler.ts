import cron from 'node-cron';
import { db } from '../db.js';
import { dispatchRun } from './runner.js';
import { newRunId } from '../lib/ids.js';
import type { AppRecord, NormalizedManifest } from '../types.js';

const jobs = new Map<string, cron.ScheduledTask>();

export function initScheduler(): void {
  const apps = db
    .prepare(
      "SELECT * FROM apps WHERE schedule_enabled = 1 AND schedule IS NOT NULL AND schedule != ''",
    )
    .all() as AppRecord[];
  for (const app of apps) {
    registerJob(app);
  }
  const count = jobs.size;
  if (count > 0) {
    console.log(`[floom] scheduler: registered ${count} cron job(s)`);
  }
}

export function registerJob(app: AppRecord): void {
  removeJob(app.id);
  if (!app.schedule || !app.schedule_enabled || !cron.validate(app.schedule)) return;

  const task = cron.schedule(app.schedule, () => {
    // Re-read the app to get current manifest (it may have been redeployed).
    const freshApp = db.prepare('SELECT * FROM apps WHERE id = ?').get(app.id) as
      | AppRecord
      | undefined;
    if (!freshApp || freshApp.status !== 'active') return;

    const manifest = JSON.parse(freshApp.manifest) as NormalizedManifest;
    const action = app.schedule_action || 'run';

    // Validate the action exists in the manifest.
    if (!manifest.actions[action]) return;

    const inputs = app.schedule_inputs ? JSON.parse(app.schedule_inputs) : {};

    // Skip if a run for this app is already in progress.
    const running = db
      .prepare(
        "SELECT COUNT(*) as cnt FROM runs WHERE app_id = ? AND status IN ('pending', 'running')",
      )
      .get(app.id) as { cnt: number };
    if (running.cnt > 0) return;

    const runId = newRunId();
    db.prepare(
      `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by) VALUES (?, ?, ?, ?, 'pending', 'schedule')`,
    ).run(runId, app.id, action, JSON.stringify(inputs));

    dispatchRun(freshApp, manifest, runId, action, inputs);
    console.log(`[floom] scheduler: triggered ${action} on app ${app.id} (run ${runId})`);
  });

  jobs.set(app.id, task);
}

export function removeJob(appId: string): void {
  const existing = jobs.get(appId);
  if (existing) {
    existing.stop();
    jobs.delete(appId);
  }
}

export function refreshJob(appId: string): void {
  const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as
    | AppRecord
    | undefined;
  if (app) {
    registerJob(app);
  } else {
    removeJob(appId);
  }
}
