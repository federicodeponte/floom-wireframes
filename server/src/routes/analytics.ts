import { Hono } from 'hono';
import { db } from '../db.js';
import { resolveWorkspaceId } from '../lib/workspace.js';

export const analyticsRouter = new Hono();

/**
 * GET /api/analytics
 * Returns workspace-scoped usage analytics in a single response.
 */
analyticsRouter.get('/', (c) => {
  const wsId = resolveWorkspaceId(c.req.header('cookie'));

  // --- Overview cards ---
  const overview = db.prepare(`
    SELECT
      COUNT(*) as total_runs,
      ROUND(AVG(CASE WHEN r.status = 'success' THEN 1.0 ELSE 0.0 END), 4) as success_rate,
      ROUND(AVG(CASE WHEN r.status = 'success' THEN r.duration_ms ELSE NULL END)) as avg_duration_ms
    FROM runs r
    JOIN apps a ON r.app_id = a.id
    WHERE a.workspace_id = ?
  `).get(wsId) as { total_runs: number; success_rate: number | null; avg_duration_ms: number | null };

  const activeApps = db.prepare(`
    SELECT COUNT(*) as cnt FROM apps WHERE workspace_id = ? AND status = 'active'
  `).get(wsId) as { cnt: number };

  // --- Runs by day (last 14 days) ---
  const runsByDay = db.prepare(`
    SELECT
      DATE(r.started_at) as date,
      SUM(CASE WHEN r.status = 'success' THEN 1 ELSE 0 END) as success,
      SUM(CASE WHEN r.status = 'error' THEN 1 ELSE 0 END) as error,
      SUM(CASE WHEN r.status = 'timeout' THEN 1 ELSE 0 END) as timeout,
      SUM(CASE WHEN r.status IN ('pending', 'running') THEN 1 ELSE 0 END) as pending
    FROM runs r
    JOIN apps a ON r.app_id = a.id
    WHERE a.workspace_id = ?
      AND r.started_at >= datetime('now', '-14 days')
    GROUP BY DATE(r.started_at)
    ORDER BY date ASC
  `).all(wsId) as Array<{
    date: string;
    success: number;
    error: number;
    timeout: number;
    pending: number;
  }>;

  // --- Top apps (last 30 days, top 5 by run count) ---
  const topApps = db.prepare(`
    SELECT
      a.name,
      COUNT(*) as run_count,
      ROUND(AVG(CASE WHEN r.status = 'success' THEN 1.0 ELSE 0.0 END), 4) as success_rate,
      ROUND(AVG(CASE WHEN r.status = 'success' THEN r.duration_ms ELSE NULL END)) as avg_duration_ms,
      MAX(r.started_at) as last_run
    FROM runs r
    JOIN apps a ON r.app_id = a.id
    WHERE a.workspace_id = ?
      AND r.started_at >= datetime('now', '-30 days')
    GROUP BY a.id
    ORDER BY run_count DESC
    LIMIT 5
  `).all(wsId) as Array<{
    name: string;
    run_count: number;
    success_rate: number;
    avg_duration_ms: number | null;
    last_run: string;
  }>;

  // --- Recent errors (last 10 failed runs) ---
  const recentErrors = db.prepare(`
    SELECT
      a.name as app_name,
      r.action,
      r.error_type,
      r.error,
      r.started_at
    FROM runs r
    JOIN apps a ON r.app_id = a.id
    WHERE a.workspace_id = ?
      AND r.status IN ('error', 'timeout')
    ORDER BY r.started_at DESC
    LIMIT 10
  `).all(wsId) as Array<{
    app_name: string;
    action: string;
    error_type: string | null;
    error: string | null;
    started_at: string;
  }>;

  // --- Active schedules ---
  const activeSchedules = db.prepare(`
    SELECT
      a.name as app_name,
      a.schedule_action as action,
      a.schedule,
      a.id as app_id
    FROM apps a
    WHERE a.workspace_id = ?
      AND a.schedule_enabled = 1
      AND a.schedule IS NOT NULL
      AND a.schedule != ''
  `).all(wsId) as Array<{
    app_name: string;
    action: string | null;
    schedule: string;
    app_id: string;
  }>;

  // Look up last run status for each scheduled app
  const schedulesWithStatus = activeSchedules.map((s) => {
    const lastRun = db.prepare(`
      SELECT status, started_at FROM runs
      WHERE app_id = ? AND triggered_by = 'schedule'
      ORDER BY started_at DESC LIMIT 1
    `).get(s.app_id) as { status: string; started_at: string } | undefined;

    return {
      app_name: s.app_name,
      action: s.action || 'run',
      schedule: s.schedule,
      schedule_human: cronToHuman(s.schedule),
      last_run_status: lastRun?.status ?? null,
      last_run_at: lastRun?.started_at ?? null,
    };
  });

  return c.json({
    overview: {
      total_runs: overview.total_runs,
      success_rate: overview.success_rate ?? 0,
      avg_duration_ms: overview.avg_duration_ms ?? 0,
      active_apps: activeApps.cnt,
    },
    runs_by_day: runsByDay,
    top_apps: topApps,
    recent_errors: recentErrors,
    active_schedules: schedulesWithStatus,
  });
});

/**
 * Convert a cron expression to a human-readable string.
 * Handles common patterns; falls back to the raw expression.
 */
function cronToHuman(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts;

  // Every minute
  if (min === '*' && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return 'Every minute';
  }

  // Every N minutes
  const everyMinMatch = min.match(/^\*\/(\d+)$/);
  if (everyMinMatch && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Every ${everyMinMatch[1]} minutes`;
  }

  // Every hour at :MM
  if (min.match(/^\d+$/) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Every hour at :${min.padStart(2, '0')}`;
  }

  // Daily at HH:MM
  if (min.match(/^\d+$/) && hour.match(/^\d+$/) && dom === '*' && mon === '*' && dow === '*') {
    return `Daily at ${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  }

  // Specific day of week
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (min.match(/^\d+$/) && hour.match(/^\d+$/) && dom === '*' && mon === '*' && dow.match(/^\d$/)) {
    const dayName = dayNames[parseInt(dow)] || dow;
    return `${dayName} at ${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  }

  return cron;
}
