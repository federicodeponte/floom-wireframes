import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { healthRouter } from './routes/health.js';
import { appsRouter } from './routes/apps.js';
import { secretsRouter } from './routes/secrets.js';

// Touch the db so the schema is initialized before any request.
void db;

const app = new Hono();

// CORS for dev where the web dev server is on a different port.
app.use('*', async (c, next) => {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (c.req.method === 'OPTIONS') return c.body(null, 204);
  await next();
});

// Error boundary -- any unhandled throw becomes a JSON 500 instead of crashing.
app.onError((err, c) => {
  console.error('[floom] unhandled error:', err);
  return c.json({ error: err.message || 'Internal server error' }, 500);
});

app.route('/api/health', healthRouter);
app.route('/api/apps', appsRouter);
app.route('/api/secrets', secretsRouter);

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
      return new Response(readFileSync(full), {
        headers: { 'Content-Type': mime },
      });
    }
    // SPA fallback
    if (existsSync(indexPath)) {
      return c.html(readFileSync(indexPath, 'utf8'));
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
});
