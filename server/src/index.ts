import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { healthRouter } from './routes/health.js';
import { mcpRouter } from './routes/mcp.js';
import { appsRouter } from './routes/apps.js';
import { secretsRouter } from './routes/secrets.js';
import { streamRouter } from './routes/stream.js';
import { authRouter } from './routes/auth.js';
import { publicRouter } from './routes/public.js';
import { hooksRouter } from './routes/hooks.js';
import { foldersRouter } from './routes/folders.js';
import { workspacesRouter } from './routes/workspaces.js';
import { documentsRouter } from './routes/documents.js';
import { initScheduler } from './services/scheduler.js';
import { startTokenRefresher } from './services/token-refresher.js';
import { backfillHubDemos } from './services/hub-demo.js';
import { oauthRouter } from './routes/oauth.js';
import { feedbackRouter } from './routes/feedback.js';
import { brandingRouter } from './routes/branding.js';
import { hubRouter } from './routes/hub.js';
import { workflowsRouter, workflowRunsRouter } from './routes/workflows.js';
import { usersRouter } from './routes/users.js';
import { analyticsRouter } from './routes/analytics.js';
import { notificationsRouter } from './routes/notifications.js';
import { alertsRouter } from './routes/alerts.js';
import { engineRouter } from './routes/engine.js';
import { startMonitor } from './services/monitor.js';
import { healMissingAppImages } from './services/image-heal.js';
import { monitoringRouter } from './routes/monitoring.js';
import {
  getCookieSecret,
  getPassword,
  readSessionCookie,
  verifySession,
} from './lib/auth.js';

// Touch the db so the schema is initialized before any request.
void db;

// ---------- 1a. Stale run cleanup ----------
// On startup, mark any runs stuck in 'pending'/'running' as 'error'. These
// were interrupted by a previous server crash or restart.
{
  const timeoutSec = Math.floor((Number(process.env.RUNNER_TIMEOUT) || 300000) / 1000);
  const stale = db.prepare(`
    UPDATE runs SET status = 'error', error_type = 'stale', error = 'Run was interrupted (server restart)', finished_at = datetime('now')
    WHERE status IN ('pending', 'running') AND started_at < datetime('now', '-' || ? || ' seconds')
  `).run(timeoutSec);
  if (stale.changes > 0) {
    console.log(`[floom] marked ${stale.changes} stale run(s) as error on startup`);
  }
}

// Fail fast if the shared password isn't configured. Do this BEFORE creating
// the app so docker compose sees a non-zero exit and restarts loudly instead
// of silently serving an insecure API.
try {
  getPassword();
  // Also materialize the cookie secret eagerly so the first request doesn't
  // race with file creation.
  getCookieSecret();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const app = new Hono();

// ---------- 1c. CORS hardening ----------
// In production, only allow the instance's own origin. In dev, also allow
// localhost origins so the Vite dev server can talk to the API.
const PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`;
app.use('*', async (c, next) => {
  const origin = c.req.header('origin');
  let allowedOrigin = PUBLIC_URL;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        allowedOrigin = origin; // Allow any localhost origin for dev
      } else if (origin === PUBLIC_URL) {
        allowedOrigin = origin;
      }
    } catch {
      // Malformed origin, use PUBLIC_URL
    }
  }
  c.header('Access-Control-Allow-Origin', allowedOrigin);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (c.req.method === 'OPTIONS') return c.body(null, 204);
  await next();
});

// Error boundary -- any unhandled throw becomes a JSON 500 instead of crashing.
app.onError((err, c) => {
  console.error('[floom] unhandled error:', err);
  return c.json({ error: err.message || 'Internal server error' }, 500);
});

// Public routes first. Auth and health are always reachable.
app.route('/api/health', healthRouter);
app.route('/api/auth', authRouter);
app.route('/api/public', publicRouter);
app.route('/api/hooks', hooksRouter);
app.route('/mcp', mcpRouter);

// GET /api/branding is public (login page reads it before auth); PATCH requires
// auth, enforced by the /api/* middleware below (which lets /api/branding pass
// via explicit allow below).

// Gate every other /api/* route behind a valid session cookie. Non-API routes
// (the SPA itself) are left open -- the client hits /api/auth/me on mount and
// renders the login page when it returns 401.
app.use('/api/*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === '/api/health' || path.startsWith('/api/health/') || path.startsWith('/api/auth/') || path.startsWith('/api/public/') || path.startsWith('/api/hooks/') || path === '/api/oauth/callback') {
    return next();
  }
  // GET /api/branding is public so the login page can fetch it.
  if (path === '/api/branding' && c.req.method === 'GET') {
    return next();
  }
  // Public Hub reads: GET /api/hub, GET /api/hub/:slug, and
  // POST /api/hub/:slug/deploy-count. Admin mutations (POST /api/hub,
  // PATCH /api/hub/:id, DELETE /api/hub/:id) remain gated below.
  if (path === '/api/hub' && c.req.method === 'GET') {
    return next();
  }
  if (path.startsWith('/api/hub/')) {
    if (c.req.method === 'GET') return next();
    if (c.req.method === 'POST' && path.endsWith('/deploy-count')) return next();
    // Public social endpoints: vote toggle, add comment
    if (c.req.method === 'POST' && path.endsWith('/vote')) return next();
    if (c.req.method === 'POST' && path.endsWith('/comments')) return next();
    // Allow deleting own comments (the route handler checks ownership)
    if (c.req.method === 'DELETE' && path.includes('/comments/')) return next();
  }
  const session = readSessionCookie(c.req.header('cookie'));
  const userId = verifySession(session);
  if (!userId) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  // Stash userId on the request header so downstream routes can read it.
  c.req.raw.headers.set('x-floom-user-id', userId);
  return next();
});

app.route('/api/workspaces', workspacesRouter);
app.route('/api/apps', appsRouter);
app.route('/api/folders', foldersRouter);
app.route('/api/secrets', secretsRouter);
app.route('/api/documents', documentsRouter);
app.route('/api/oauth', oauthRouter);
app.route('/api/stream', streamRouter);
app.route('/api/feedback', feedbackRouter);
app.route('/api/branding', brandingRouter);
app.route('/api/hub', hubRouter);
app.route('/api/workflows', workflowsRouter);
app.route('/api/workflow-runs', workflowRunsRouter);
app.route('/api/users', usersRouter);
app.route('/api/analytics', analyticsRouter);
app.route('/api/notifications', notificationsRouter);
app.route('/api/alerts', alertsRouter);
app.route('/api/engine', engineRouter);
app.route('/api/monitoring', monitoringRouter);

// ----- static web serving -----
// In dev: ../web/dist ; in prod (dist/index.js): ../../web/dist
const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  resolve(here, '..', 'web', 'dist'),
  resolve(here, '..', '..', 'web', 'dist'),
  resolve(here, '..', '..', '..', 'web', 'dist'),
];
const webDist = candidates.find((p) => existsSync(p)) || null;

if (webDist) {
  // Hand-rolled static file serving to avoid path-quirks across hono versions.
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
  };

  const indexPath = join(webDist, 'index.html');

  app.get('*', (c) => {
    const url = new URL(c.req.url);
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    const full = join(webDist, rel);
    // Reject any attempt to escape the dist dir.
    if (!full.startsWith(webDist)) return c.text('Not found', 404);
    if (existsSync(full) && statSync(full).isFile()) {
      const ext = extname(full).toLowerCase();
      const mime = mimeTypes[ext] || 'application/octet-stream';
      const headers: Record<string, string> = { 'Content-Type': mime };
      // 1d. Static asset caching: Vite hashed filenames get long-lived cache
      if (full.includes('/assets/') && (ext === '.js' || ext === '.css')) {
        headers['Cache-Control'] = 'public, max-age=31536000, immutable';
      } else if (ext === '.html') {
        headers['Cache-Control'] = 'no-cache';
      }
      return new Response(readFileSync(full), { headers });
    }
    // SPA fallback
    if (existsSync(indexPath)) {
      return new Response(readFileSync(indexPath, 'utf8'), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
      });
    }
    return c.text('Web bundle missing', 500);
  });
} else {
  app.get('/', (c) =>
    c.json({
      ok: true,
      message: 'Floom Docker API is running. Web bundle not built yet.',
    }),
  );
}

const port = Number(process.env.PORT || 3000);
const host = process.env.BIND_HOST || '127.0.0.1';

serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[floom] listening on http://${info.address}:${info.port}`);
  initScheduler();
  startTokenRefresher();
  startMonitor();

  // ---------- image auto-heal ----------
  // Walk every active app on boot and rebuild any Docker image that's been
  // wiped off the host (e.g. by a stray `docker image prune -a`). Async so
  // it doesn't block request handling. Rate-limited at 3 concurrent builds
  // to keep from thrashing the daemon.
  //
  // Background on why this exists: on 2026-04-10 a routine disk cleanup
  // ran `docker image prune -a -f --filter "until=2h"` which wiped every
  // floom-app-* image because `-a` considers any tagged image not
  // referenced by a *running* container as "unused". Apps only have
  // containers in flight for seconds at a time, so between runs everything
  // was eligible. The HTTP health check still returned 200 because
  // dispatch still succeeded; failures happened asynchronously inside the
  // worker. Detection took ~18h.
  setImmediate(() => {
    healMissingAppImages().catch((err) => {
      console.error('[floom] image auto-heal crashed:', err);
    });
  });

  // Kick off hub demo backfill in the background. Each entry takes ~30-60s
  // to build, so doing this synchronously would block the server from
  // accepting requests for several minutes on first boot. Errors inside
  // backfillHubDemos are already logged per-entry.
  setImmediate(() => {
    backfillHubDemos().catch((err) => {
      console.error('[floom] hub demo backfill crashed:', err);
    });
  });
});
