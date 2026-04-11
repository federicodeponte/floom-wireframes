import { Hono } from 'hono';
import { getCanaryResult, getCachedCanary } from '../services/canary.js';
import { healMissingAppImages } from '../services/image-heal.js';

export const monitoringRouter = new Hono();

/**
 * GET /api/monitoring/canary
 * Returns the most recent cached canary result without triggering a new run.
 * The Monitoring page polls this every 30s.
 */
monitoringRouter.get('/canary', (c) => {
  const cached = getCachedCanary();
  if (!cached) {
    return c.json({
      ok: null,
      status: 'never-run',
      message: 'Canary has not run yet. POST /api/monitoring/canary/run to trigger it.',
    });
  }
  return c.json({
    ok: cached.ok,
    status: cached.status,
    app_id: cached.appId,
    app_name: cached.appName,
    run_id: cached.runId,
    duration_ms: cached.durationMs,
    output_size: cached.outputSize,
    error: cached.error,
    checked_at: cached.checkedAt,
  });
});

/**
 * POST /api/monitoring/canary/run
 * Force a fresh canary run (bypasses the 5-minute cache) and returns the
 * result. Wired to the "Run now" button on the Monitoring page.
 */
monitoringRouter.post('/canary/run', async (c) => {
  const result = await getCanaryResult(true);
  return c.json({
    ok: result.ok,
    status: result.status,
    app_id: result.appId,
    app_name: result.appName,
    run_id: result.runId,
    duration_ms: result.durationMs,
    output_size: result.outputSize,
    error: result.error,
    checked_at: result.checkedAt,
  });
});

/**
 * POST /api/monitoring/heal-images
 * Manually trigger a heal pass over every active app. Returns the summary.
 * Used by the one-shot rebuild-all-apps script and as a manual escape hatch
 * when you need to rebuild missing images without a server restart.
 */
monitoringRouter.post('/heal-images', async (c) => {
  const summary = await healMissingAppImages();
  return c.json({
    checked: summary.checked,
    missing: summary.missing,
    healed: summary.healed,
    failed: summary.failed,
    skipped: summary.skipped,
    duration_ms: summary.durationMs,
    details: summary.details,
  });
});
