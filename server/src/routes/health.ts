import { Hono } from 'hono';
import { execSync } from 'node:child_process';
import Dockerode from 'dockerode';
import { db } from '../db.js';
import { getCanaryResult, getCachedCanary } from '../services/canary.js';

export const healthRouter = new Hono();

healthRouter.get('/', async (c) => {
  const checks = {
    sqlite: false,
    docker: false,
    disk_ok: false,
  };

  // SQLite
  try {
    db.prepare('SELECT 1').get();
    checks.sqlite = true;
  } catch {}

  // Docker daemon
  try {
    const docker = new Dockerode();
    await docker.ping();
    checks.docker = true;
  } catch {}

  // Disk (data dir > 1GB free)
  // Use awk to extract the Available column, compatible with both GNU and BusyBox df.
  try {
    const dir = '/data';
    const stats = execSync(`df ${dir} 2>/dev/null | awk 'NR==2{print $4}'`).toString().trim();
    checks.disk_ok = parseInt(stats) > 1048576; // 1GB in KB
  } catch {
    try {
      const stats = execSync("df . 2>/dev/null | awk 'NR==2{print $4}'").toString().trim();
      checks.disk_ok = parseInt(stats) > 1048576;
    } catch {}
  }

  // Surface the most recent cached canary result so monitoring that only
  // polls /api/health still picks up the deeper signal. This read is
  // non-blocking; it does NOT trigger a new canary run.
  const canary = getCachedCanary();

  const shallowOk = Object.values(checks).every(Boolean);
  const canaryOk = canary === null || canary.ok;
  const allOk = shallowOk && canaryOk;

  return c.json(
    {
      ok: allOk,
      checks,
      canary: canary
        ? {
            ok: canary.ok,
            status: canary.status,
            app_id: canary.appId,
            app_name: canary.appName,
            duration_ms: canary.durationMs,
            checked_at: canary.checkedAt,
            error: canary.error,
          }
        : null,
      service: 'floom-docker',
      version: '1.0.0',
      time: new Date().toISOString(),
    },
    allOk ? 200 : 503,
  );
});

/**
 * Deep health check. Actually dispatches a run on a canary app and waits
 * for it to finish. Returns 200 only if dispatch succeeds AND the container
 * exits 0 AND produces non-empty output within the timeout.
 *
 * Cached for 5 minutes so frequent pollers don't hammer docker builds.
 */
healthRouter.get('/deep', async (c) => {
  const force = c.req.query('force') === '1' || c.req.query('force') === 'true';
  const canary = await getCanaryResult(force);
  return c.json(
    {
      ok: canary.ok,
      canary: {
        ok: canary.ok,
        status: canary.status,
        app_id: canary.appId,
        app_name: canary.appName,
        run_id: canary.runId,
        duration_ms: canary.durationMs,
        output_size: canary.outputSize,
        error: canary.error,
        checked_at: canary.checkedAt,
      },
      service: 'floom-docker',
      time: new Date().toISOString(),
    },
    canary.ok ? 200 : 503,
  );
});
