import { execSync } from 'node:child_process';
import Dockerode from 'dockerode';
import { db } from '../db.js';
import { newAlertId } from '../lib/ids.js';
import { notify } from './notifier.js';

const CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

type AlertLevel = 'critical' | 'warning' | 'info';
type AlertCategory =
  | 'secret'
  | 'oauth'
  | 'docker'
  | 'disk'
  | 'failure_rate'
  | 'schedule'
  | 'stale_app';

interface AlertCandidate {
  workspaceId: string;
  level: AlertLevel;
  category: AlertCategory;
  title: string;
  detail: string | null;
  appId: string | null;
  /** Unique key used to deduplicate alerts. Same key = same ongoing issue. */
  dedupeKey: string;
}

/**
 * Upsert an alert: create if no matching unresolved alert exists, otherwise
 * skip (idempotent). Returns true if a new alert was created.
 */
function upsertAlert(candidate: AlertCandidate): boolean {
  // Check for an existing unresolved alert with the same dedupe signature.
  const existing = db
    .prepare(
      `SELECT id FROM alerts
       WHERE workspace_id = ? AND category = ? AND title = ? AND resolved = 0
       ${candidate.appId ? 'AND app_id = ?' : 'AND app_id IS NULL'}
       LIMIT 1`,
    )
    .get(
      ...(candidate.appId
        ? [candidate.workspaceId, candidate.category, candidate.title, candidate.appId]
        : [candidate.workspaceId, candidate.category, candidate.title]),
    ) as { id: string } | undefined;

  if (existing) return false; // Already tracked, don't duplicate.

  const id = newAlertId();
  db.prepare(
    `INSERT INTO alerts (id, workspace_id, level, category, title, detail, app_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, candidate.workspaceId, candidate.level, candidate.category, candidate.title, candidate.detail, candidate.appId);

  console.log(`[monitor] ${candidate.level.toUpperCase()}: ${candidate.title}`);

  // Escalate critical and warning alerts via webhook notifications.
  if (candidate.level === 'critical' || candidate.level === 'warning') {
    notify(candidate.workspaceId, 'alert_created', {
      alert_id: id,
      level: candidate.level,
      category: candidate.category,
      title: candidate.title,
      detail: candidate.detail,
      app_id: candidate.appId,
    });
  }

  return true;
}

/**
 * Auto-resolve alerts matching a given category + optional app_id in a
 * workspace. Returns the number of resolved alerts.
 */
function autoResolve(workspaceId: string, category: AlertCategory, appId?: string | null): number {
  let result;
  if (appId) {
    result = db
      .prepare(
        "UPDATE alerts SET resolved = 1 WHERE workspace_id = ? AND category = ? AND app_id = ? AND resolved = 0",
      )
      .run(workspaceId, category, appId);
  } else {
    result = db
      .prepare(
        "UPDATE alerts SET resolved = 1 WHERE workspace_id = ? AND category = ? AND app_id IS NULL AND resolved = 0",
      )
      .run(workspaceId, category);
  }
  return result.changes;
}

/**
 * Auto-resolve alerts matching category across ALL workspaces (for global
 * checks like docker/disk that aren't workspace-specific).
 */
function autoResolveGlobal(category: AlertCategory): number {
  const result = db
    .prepare("UPDATE alerts SET resolved = 1 WHERE category = ? AND resolved = 0")
    .run(category);
  return result.changes;
}

// ────────────────────────────── Check implementations ──────────────────────────────

interface AppRow {
  id: string;
  name: string;
  manifest: string;
  status: string;
  workspace_id: string;
  schedule: string | null;
  schedule_enabled: number;
}

/**
 * 1. Secret health: for each app, check if secrets_needed are all configured.
 */
function checkSecretHealth(): void {
  const apps = db
    .prepare("SELECT id, name, manifest, workspace_id FROM apps WHERE status = 'active'")
    .all() as AppRow[];

  for (const app of apps) {
    let manifest: { secrets_needed?: string[] };
    try {
      manifest = JSON.parse(app.manifest);
    } catch {
      continue;
    }

    const needed = manifest.secrets_needed;
    if (!needed || needed.length === 0) {
      autoResolve(app.workspace_id, 'secret', app.id);
      continue;
    }

    // Collect configured secret names: global (workspace-level) + app-scoped.
    const configured = db
      .prepare(
        `SELECT DISTINCT name FROM secrets
         WHERE (workspace_id = ? AND app_id IS NULL)
            OR app_id = ?`,
      )
      .all(app.workspace_id, app.id) as { name: string }[];
    const configuredNames = new Set(configured.map((s) => s.name));

    const missing = needed.filter((s) => !configuredNames.has(s));

    if (missing.length === 0) {
      autoResolve(app.workspace_id, 'secret', app.id);
    } else {
      upsertAlert({
        workspaceId: app.workspace_id,
        level: 'warning',
        category: 'secret',
        title: `Missing secrets for ${app.name}`,
        detail: `Secrets not configured: ${missing.join(', ')}`,
        appId: app.id,
        dedupeKey: `secret:${app.id}`,
      });
    }
  }
}

/**
 * 2. OAuth token expiry: tokens expiring within 24h = warning, already expired = error.
 */
function checkOAuthExpiry(): void {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  interface OAuthRow {
    id: string;
    workspace_id: string;
    expires_at: string;
    account_label: string | null;
    provider_slug: string;
  }

  const connections = db
    .prepare(
      `SELECT c.id, c.workspace_id, c.expires_at, c.account_label, p.slug AS provider_slug
       FROM oauth_connections c
       JOIN oauth_providers p ON p.id = c.provider_id
       WHERE c.expires_at IS NOT NULL`,
    )
    .all() as OAuthRow[];

  // Track which connections still have issues to know what to auto-resolve.
  const activeIssueKeys = new Set<string>();

  for (const conn of connections) {
    const expiresAt = new Date(conn.expires_at);
    const label = conn.account_label || conn.provider_slug;

    if (expiresAt <= now) {
      // Already expired.
      activeIssueKeys.add(`oauth:${conn.id}`);
      upsertAlert({
        workspaceId: conn.workspace_id,
        level: 'warning',
        category: 'oauth',
        title: `OAuth token expired: ${label}`,
        detail: `${conn.provider_slug} token expired at ${conn.expires_at}. Re-authenticate to fix.`,
        appId: null,
        dedupeKey: `oauth:${conn.id}`,
      });
    } else if (expiresAt.toISOString() <= in24h) {
      // Expiring soon.
      activeIssueKeys.add(`oauth:${conn.id}`);
      upsertAlert({
        workspaceId: conn.workspace_id,
        level: 'warning',
        category: 'oauth',
        title: `OAuth token expiring soon: ${label}`,
        detail: `${conn.provider_slug} token expires at ${conn.expires_at}.`,
        appId: null,
        dedupeKey: `oauth:${conn.id}`,
      });
    }
  }

  // Auto-resolve oauth alerts for connections that are no longer expiring.
  const unresolvedOauth = db
    .prepare("SELECT id, title FROM alerts WHERE category = 'oauth' AND resolved = 0")
    .all() as { id: string; title: string }[];

  for (const alert of unresolvedOauth) {
    // If none of the active issues match this alert title, resolve it.
    const stillActive = connections.some(
      (c) =>
        activeIssueKeys.has(`oauth:${c.id}`) &&
        (alert.title.includes(c.account_label || c.provider_slug)),
    );
    if (!stillActive) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE id = ?").run(alert.id);
    }
  }
}

/**
 * 3. Stale apps: failed status or no runs in 30+ days.
 */
function checkStaleApps(): void {
  // Apps with status = 'failed'.
  const failedApps = db
    .prepare("SELECT id, name, workspace_id FROM apps WHERE status = 'failed'")
    .all() as AppRow[];

  for (const app of failedApps) {
    upsertAlert({
      workspaceId: app.workspace_id,
      level: 'warning',
      category: 'stale_app',
      title: `App in failed state: ${app.name}`,
      detail: 'App deployment failed. Redeploy or delete to clear this alert.',
      appId: app.id,
      dedupeKey: `stale_app:failed:${app.id}`,
    });
  }

  // Apps that haven't run in 30+ days.
  const staleApps = db
    .prepare(
      `SELECT a.id, a.name, a.workspace_id, MAX(r.started_at) AS last_run
       FROM apps a
       LEFT JOIN runs r ON r.app_id = a.id
       WHERE a.status = 'active'
       GROUP BY a.id
       HAVING last_run IS NOT NULL AND last_run < datetime('now', '-30 days')`,
    )
    .all() as (AppRow & { last_run: string })[];

  for (const app of staleApps) {
    upsertAlert({
      workspaceId: app.workspace_id,
      level: 'warning',
      category: 'stale_app',
      title: `Stale app: ${app.name}`,
      detail: `No runs in 30+ days. Last run: ${app.last_run}`,
      appId: app.id,
      dedupeKey: `stale_app:stale:${app.id}`,
    });
  }

  // Auto-resolve stale_app alerts for apps that are now active and have recent runs,
  // or for failed apps that are now active.
  const activeApps = db
    .prepare("SELECT id, workspace_id FROM apps WHERE status = 'active'")
    .all() as { id: string; workspace_id: string }[];

  for (const app of activeApps) {
    const hasRecentRun = db
      .prepare(
        "SELECT 1 FROM runs WHERE app_id = ? AND started_at >= datetime('now', '-30 days') LIMIT 1",
      )
      .get(app.id);

    if (hasRecentRun) {
      autoResolve(app.workspace_id, 'stale_app', app.id);
    }
  }
}

/**
 * 4. Docker health: can we ping the Docker daemon?
 */
async function checkDockerHealth(): Promise<void> {
  // All workspaces get the same docker alert since it's a global resource.
  const workspaces = db.prepare('SELECT id FROM workspaces').all() as { id: string }[];

  try {
    const docker = new Dockerode();
    await docker.ping();
    // Docker is healthy, auto-resolve any docker alerts.
    autoResolveGlobal('docker');
  } catch {
    for (const ws of workspaces) {
      upsertAlert({
        workspaceId: ws.id,
        level: 'critical',
        category: 'docker',
        title: 'Docker daemon unreachable',
        detail: 'Cannot connect to the Docker daemon. App builds and runs will fail.',
        appId: null,
        dedupeKey: `docker:${ws.id}`,
      });
    }
  }
}

/**
 * 5. Disk space: <1GB free = error, <5GB = warning.
 */
function checkDiskSpace(): void {
  const workspaces = db.prepare('SELECT id FROM workspaces').all() as { id: string }[];

  let freeKB = 0;
  try {
    const dir = '/data';
    const stats = execSync(`df ${dir} 2>/dev/null | awk 'NR==2{print $4}'`).toString().trim();
    freeKB = parseInt(stats) || 0;
  } catch {
    try {
      const stats = execSync("df . 2>/dev/null | awk 'NR==2{print $4}'").toString().trim();
      freeKB = parseInt(stats) || 0;
    } catch {
      return; // Can't check disk space, skip.
    }
  }

  const freeGB = freeKB / 1048576;

  if (freeGB < 1) {
    for (const ws of workspaces) {
      upsertAlert({
        workspaceId: ws.id,
        level: 'critical',
        category: 'disk',
        title: 'Disk space critically low',
        detail: `Only ${freeGB.toFixed(2)} GB free. App builds may fail.`,
        appId: null,
        dedupeKey: `disk:critical:${ws.id}`,
      });
    }
  } else if (freeGB < 5) {
    for (const ws of workspaces) {
      upsertAlert({
        workspaceId: ws.id,
        level: 'warning',
        category: 'disk',
        title: 'Disk space low',
        detail: `${freeGB.toFixed(2)} GB free. Consider cleaning up old images.`,
        appId: null,
        dedupeKey: `disk:warning:${ws.id}`,
      });
    }
  } else {
    // Disk is fine, auto-resolve.
    autoResolveGlobal('disk');
  }
}

/**
 * 6. Recent failure rate: >50% of runs in the last hour failed = critical.
 */
function checkFailureRate(): void {
  interface RateRow {
    workspace_id: string;
    total: number;
    failed: number;
  }

  const rates = db
    .prepare(
      `SELECT a.workspace_id,
              COUNT(*) AS total,
              SUM(CASE WHEN r.status IN ('error', 'timeout') THEN 1 ELSE 0 END) AS failed
       FROM runs r
       JOIN apps a ON a.id = r.app_id
       WHERE r.started_at >= datetime('now', '-1 hour')
       GROUP BY a.workspace_id`,
    )
    .all() as RateRow[];

  // Track workspaces with active high failure rates.
  const highFailureWorkspaces = new Set<string>();

  for (const row of rates) {
    const failRate = row.total > 0 ? row.failed / row.total : 0;
    if (row.total >= 2 && failRate > 0.5) {
      highFailureWorkspaces.add(row.workspace_id);
      upsertAlert({
        workspaceId: row.workspace_id,
        level: 'critical',
        category: 'failure_rate',
        title: 'High failure rate',
        detail: `${row.failed}/${row.total} runs failed in the last hour (${(failRate * 100).toFixed(0)}%).`,
        appId: null,
        dedupeKey: `failure_rate:${row.workspace_id}`,
      });
    }
  }

  // Auto-resolve failure_rate alerts for workspaces that are now healthy.
  const unresolvedFR = db
    .prepare("SELECT id, workspace_id FROM alerts WHERE category = 'failure_rate' AND resolved = 0")
    .all() as { id: string; workspace_id: string }[];

  for (const alert of unresolvedFR) {
    if (!highFailureWorkspaces.has(alert.workspace_id)) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE id = ?").run(alert.id);
    }
  }
}

/**
 * 7. Schedule health: apps with schedule_enabled=1 whose last run was >2x
 * the schedule interval ago.
 */
function checkScheduleHealth(): void {
  const scheduledApps = db
    .prepare(
      "SELECT id, name, workspace_id, schedule FROM apps WHERE schedule_enabled = 1 AND schedule IS NOT NULL AND schedule != ''",
    )
    .all() as AppRow[];

  const activeScheduleIssues = new Set<string>();

  for (const app of scheduledApps) {
    if (!app.schedule) continue;

    const intervalMs = cronToMs(app.schedule);
    if (!intervalMs) continue;

    const lastRun = db
      .prepare(
        "SELECT started_at FROM runs WHERE app_id = ? ORDER BY started_at DESC LIMIT 1",
      )
      .get(app.id) as { started_at: string } | undefined;

    if (!lastRun) continue; // Never run before; scheduler will pick it up.

    const elapsed = Date.now() - new Date(lastRun.started_at + 'Z').getTime();
    if (elapsed > intervalMs * 2) {
      activeScheduleIssues.add(app.id);
      upsertAlert({
        workspaceId: app.workspace_id,
        level: 'warning',
        category: 'schedule',
        title: `Missed schedule: ${app.name}`,
        detail: `Last run was ${Math.round(elapsed / 60000)}m ago, expected every ${Math.round(intervalMs / 60000)}m.`,
        appId: app.id,
        dedupeKey: `schedule:${app.id}`,
      });
    }
  }

  // Auto-resolve schedule alerts for apps that are back on track.
  const unresolvedSchedule = db
    .prepare("SELECT id, app_id FROM alerts WHERE category = 'schedule' AND resolved = 0")
    .all() as { id: string; app_id: string | null }[];

  for (const alert of unresolvedSchedule) {
    if (alert.app_id && !activeScheduleIssues.has(alert.app_id)) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE id = ?").run(alert.id);
    }
  }
}

/**
 * Convert a cron expression to approximate milliseconds between runs.
 * Handles common patterns; returns null for expressions we can't parse.
 */
function cronToMs(expr: string): number | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length < 5) return null;

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;

  // Every N minutes: */N * * * *
  if (minute.startsWith('*/') && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const n = parseInt(minute.slice(2));
    if (n > 0) return n * 60 * 1000;
  }

  // Every hour: 0 * * * * or specific minute: N * * * *
  if (hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 60 * 60 * 1000;
  }

  // Every N hours: 0 */N * * *
  if (hour.startsWith('*/') && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const n = parseInt(hour.slice(2));
    if (n > 0) return n * 60 * 60 * 1000;
  }

  // Specific hour(s) every day: M H * * *
  if (dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 24 * 60 * 60 * 1000;
  }

  // Weekly: M H * * D
  if (dayOfMonth === '*' && month === '*' && dayOfWeek !== '*') {
    return 7 * 24 * 60 * 60 * 1000;
  }

  // Fallback: assume daily.
  return 24 * 60 * 60 * 1000;
}

// ────────────────────────────── Main loop ──────────────────────────────

async function runAllChecks(): Promise<void> {
  try {
    checkSecretHealth();
  } catch (err) {
    console.error('[monitor] secretHealth check failed:', err);
  }

  try {
    checkOAuthExpiry();
  } catch (err) {
    console.error('[monitor] oauthExpiry check failed:', err);
  }

  try {
    checkStaleApps();
  } catch (err) {
    console.error('[monitor] staleApps check failed:', err);
  }

  try {
    await checkDockerHealth();
  } catch (err) {
    console.error('[monitor] dockerHealth check failed:', err);
  }

  try {
    checkDiskSpace();
  } catch (err) {
    console.error('[monitor] diskSpace check failed:', err);
  }

  try {
    checkFailureRate();
  } catch (err) {
    console.error('[monitor] failureRate check failed:', err);
  }

  try {
    checkScheduleHealth();
  } catch (err) {
    console.error('[monitor] scheduleHealth check failed:', err);
  }
}

export function startMonitor(): void {
  // Run immediately, then every 5 minutes.
  void runAllChecks();
  setInterval(() => {
    void runAllChecks();
  }, CHECK_INTERVAL_MS);
  console.log('[monitor] started (every 5m)');
}
