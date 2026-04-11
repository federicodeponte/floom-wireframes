import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { newSecretId, newVersionId, newWorkspaceId } from './lib/ids.js';
import bcrypt from 'bcryptjs';

export const DATA_DIR = process.env.DATA_DIR || './data';
export const APPS_DIR = join(DATA_DIR, 'apps');
const DB_PATH = join(DATA_DIR, 'floom.db');

mkdirSync(APPS_DIR, { recursive: true });
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    manifest TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    docker_image TEXT,
    code_path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    inputs TEXT,
    outputs TEXT,
    logs TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    error_type TEXT,
    duration_ms INTEGER,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_runs_app_id ON runs(app_id);
  CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);
`);

// ---------- secrets table migration ----------
// Old schema: (name TEXT PRIMARY KEY, value TEXT, created_at TEXT)
// New schema: (id TEXT PRIMARY KEY, name TEXT, value TEXT, app_id TEXT, created_at TEXT)
// Detect old schema by checking if 'app_id' column exists.
const secretsCols = db
  .prepare("PRAGMA table_info(secrets)")
  .all() as { name: string }[];
const hasAppId = secretsCols.some((c) => c.name === 'app_id');

if (secretsCols.length === 0) {
  // Table doesn't exist yet -- create with new schema.
  db.exec(`
    CREATE TABLE secrets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      app_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_secrets_unique ON secrets(name, COALESCE(app_id, '__global__'));
  `);
} else if (!hasAppId) {
  // Migrate from old schema to new schema.
  const oldRows = db.prepare('SELECT name, value, created_at FROM secrets').all() as {
    name: string;
    value: string;
    created_at: string;
  }[];
  db.exec('DROP TABLE secrets');
  db.exec(`
    CREATE TABLE secrets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      app_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_secrets_unique ON secrets(name, COALESCE(app_id, '__global__'));
  `);
  const insert = db.prepare(
    'INSERT INTO secrets (id, name, value, app_id, created_at) VALUES (?, ?, ?, NULL, ?)',
  );
  for (const row of oldRows) {
    insert.run(newSecretId(), row.name, row.value, row.created_at);
  }
} else {
  // New schema already in place. Ensure the unique index exists.
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_secrets_unique ON secrets(name, COALESCE(app_id, \'__global__\'))',
  );
}

// ---------- public sharing migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN published_slug TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN public_access INTEGER DEFAULT 0');
} catch {
  // column already exists
}
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_apps_published_slug ON apps(published_slug) WHERE published_slug IS NOT NULL',
);

// ---------- runs triggered_by migration ----------
try {
  db.exec("ALTER TABLE runs ADD COLUMN triggered_by TEXT DEFAULT 'manual'");
} catch {
  // column already exists
}

// ---------- webhook columns migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN webhook_enabled INTEGER DEFAULT 0');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN webhook_token_hash TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN webhook_token_prefix TEXT');
} catch {
  // column already exists
}

// ---------- app versioning migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN current_version INTEGER DEFAULT 1');
} catch {
  // column already exists
}

db.exec(`
  CREATE TABLE IF NOT EXISTS app_versions (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    code_path TEXT NOT NULL,
    docker_image TEXT NOT NULL,
    change_note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_versions_app ON app_versions(app_id, version DESC);
`);

// ---------- backfill v1 for pre-versioning apps ----------
{
  const missing = db.prepare(`
    SELECT a.id, a.code_path, a.docker_image
    FROM apps a
    LEFT JOIN app_versions v ON v.app_id = a.id AND v.version = 1
    WHERE v.id IS NULL AND a.docker_image IS NOT NULL
  `).all() as Array<{ id: string; code_path: string; docker_image: string }>;
  for (const app of missing) {
    db.prepare(
      `INSERT INTO app_versions (id, app_id, version, code_path, docker_image) VALUES (?, ?, 1, ?, ?)`,
    ).run(newVersionId(), app.id, app.code_path, app.docker_image);
  }
}

// ---------- staging_version column migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN staging_version INTEGER');
} catch {
  // column already exists
}

// ---------- runs environment column migration ----------
try {
  db.exec("ALTER TABLE runs ADD COLUMN environment TEXT DEFAULT 'production'");
} catch {
  // column already exists
}

// ---------- schedule columns migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN schedule TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN schedule_enabled INTEGER DEFAULT 0');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN schedule_action TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN schedule_inputs TEXT');
} catch {
  // column already exists
}

// ---------- labels + folders migration ----------
try {
  db.exec("ALTER TABLE apps ADD COLUMN labels TEXT DEFAULT '[]'");
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE apps ADD COLUMN folder_id TEXT');
} catch {
  // column already exists
}

db.exec(`
  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ---------- feedback loop columns migration ----------
try {
  db.exec('ALTER TABLE runs ADD COLUMN parent_run_id TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE runs ADD COLUMN feedback TEXT');
} catch {
  // column already exists
}

// ---------- workspaces table + migration ----------
export const DEFAULT_WORKSPACE_ID = 'ws_default';
// Shared workspace that owns auto-deployed hub demo apps. Hub entries that
// successfully import point their demo_app_id at an app in this workspace,
// and the public try_url sends visitors to that app's published run page.
export const HUB_DEMO_WORKSPACE_ID = 'ws_hub_demos';

db.exec(`
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    icon TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Ensure default workspace exists.
{
  const existing = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(DEFAULT_WORKSPACE_ID) as { id: string } | undefined;
  if (!existing) {
    db.prepare(
      'INSERT INTO workspaces (id, name, slug) VALUES (?, ?, ?)',
    ).run(DEFAULT_WORKSPACE_ID, 'Default', 'default');
  }
}

// Ensure shared hub-demos workspace exists.
{
  const existing = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(HUB_DEMO_WORKSPACE_ID) as { id: string } | undefined;
  if (!existing) {
    db.prepare(
      'INSERT INTO workspaces (id, name, slug) VALUES (?, ?, ?)',
    ).run(HUB_DEMO_WORKSPACE_ID, 'Hub Demos', 'hub-demos');
  }
}

// Add workspace_id column to apps, secrets, folders (idempotent).
try {
  db.exec('ALTER TABLE apps ADD COLUMN workspace_id TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE secrets ADD COLUMN workspace_id TEXT');
} catch {
  // column already exists
}
try {
  db.exec('ALTER TABLE folders ADD COLUMN workspace_id TEXT');
} catch {
  // column already exists
}

// Assign existing apps and folders to default workspace.
db.prepare('UPDATE apps SET workspace_id = ? WHERE workspace_id IS NULL').run(DEFAULT_WORKSPACE_ID);
db.prepare('UPDATE folders SET workspace_id = ? WHERE workspace_id IS NULL').run(DEFAULT_WORKSPACE_ID);
// Assign non-app-scoped secrets to default workspace (leave app-scoped secrets'
// workspace_id NULL for now; they inherit from their app's workspace).
db.prepare('UPDATE secrets SET workspace_id = ? WHERE workspace_id IS NULL AND app_id IS NULL').run(DEFAULT_WORKSPACE_ID);

// Update the secrets unique index to include workspace_id, so different
// workspaces can each have a secret with the same name.
db.exec('DROP INDEX IF EXISTS idx_secrets_unique');
db.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_secrets_unique ON secrets(name, COALESCE(app_id, '__global__'), COALESCE(workspace_id, '__none__'))",
);

// ---------- documents table (knowledge/context) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    raw_text TEXT NOT NULL,
    file_size INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_docs_workspace ON documents(workspace_id);
`);

// ---------- documents folder_id migration ----------
try {
  db.exec('ALTER TABLE documents ADD COLUMN folder_id TEXT');
} catch {
  // column already exists
}
db.exec('CREATE INDEX IF NOT EXISTS idx_docs_folder ON documents(folder_id)');

// ---------- oauth tables ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    client_id TEXT,
    client_secret TEXT,
    auth_url TEXT NOT NULL,
    token_url TEXT NOT NULL,
    scopes TEXT NOT NULL DEFAULT '',
    icon TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS oauth_connections (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    provider_id TEXT NOT NULL REFERENCES oauth_providers(id),
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TEXT,
    token_scopes TEXT,
    account_label TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_conn_workspace ON oauth_connections(workspace_id);
`);

// Seed pre-configured OAuth providers.
{
  const providers = [
    { slug: 'google', name: 'Google', auth_url: 'https://accounts.google.com/o/oauth2/v2/auth', token_url: 'https://oauth2.googleapis.com/token', scopes: 'openid email profile', icon: 'G' },
    { slug: 'slack', name: 'Slack', auth_url: 'https://slack.com/oauth/v2/authorize', token_url: 'https://slack.com/api/oauth.v2.access', scopes: 'chat:write channels:read', icon: 'S' },
    { slug: 'github', name: 'GitHub', auth_url: 'https://github.com/login/oauth/authorize', token_url: 'https://github.com/login/oauth/access_token', scopes: 'repo read:user', icon: 'GH' },
    { slug: 'microsoft', name: 'Microsoft', auth_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', scopes: 'openid email Mail.Read', icon: 'M' },
    { slug: 'notion', name: 'Notion', auth_url: 'https://api.notion.com/v1/oauth/authorize', token_url: 'https://api.notion.com/v1/oauth/token', scopes: '', icon: 'N' },
  ];

  const insert = db.prepare(
    `INSERT OR IGNORE INTO oauth_providers (id, name, slug, auth_url, token_url, scopes, icon)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of providers) {
    insert.run(`oap_${p.slug}`, p.name, p.slug, p.auth_url, p.token_url, p.scopes, p.icon);
  }
}

// ---------- feedback table ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    email TEXT,
    page_url TEXT,
    user_agent TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback(status, created_at DESC);
`);

// ---------- source_url on apps (Hub / GitHub import) ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN source_url TEXT');
} catch {
  // column already exists
}

// ---------- hub_entries table (Floom Hub marketplace) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS hub_entries (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    source_url TEXT NOT NULL,
    manifest_url TEXT NOT NULL,
    category TEXT,
    author TEXT,
    icon TEXT,
    featured INTEGER NOT NULL DEFAULT 0,
    deploy_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_hub_category ON hub_entries(category);
  CREATE INDEX IF NOT EXISTS idx_hub_featured ON hub_entries(featured DESC, created_at DESC);
`);

// try_url is an optional live-demo link shown as a "Try now" button on hub cards.
// Added after initial schema; wrapped in try/catch so re-runs don't fail.
try {
  db.exec("ALTER TABLE hub_entries ADD COLUMN try_url TEXT DEFAULT ''");
} catch {
  // column already exists
}

// demo_app_id points to the app auto-deployed into the shared ws_hub_demos
// workspace on behalf of this hub entry. NULL = no demo yet (either never
// attempted, or the last attempt failed). The hub-demo service owns this.
try {
  db.exec('ALTER TABLE hub_entries ADD COLUMN demo_app_id TEXT');
} catch {
  // column already exists
}

// is_private marks entries whose upstream repo is not publicly fetchable.
// The hub-demo service uses it to skip these cleanly instead of logging a
// 404 on every backfill pass.
try {
  db.exec('ALTER TABLE hub_entries ADD COLUMN is_private INTEGER DEFAULT 0');
} catch {
  // column already exists
}

// Seed initial hub entries. INSERT OR IGNORE so re-runs don't duplicate.
{
  type Seed = {
    id: string;
    slug: string;
    name: string;
    description: string;
    source_url: string;
    manifest_url: string;
    category: string;
    author: string;
    icon: string;
    featured: number;
  };
  const seeds: Seed[] = [
    {
      id: 'hub_openblog',
      slug: 'openblog',
      name: 'OpenBlog',
      description:
        'AI blog post generator. Give it a topic, get a full post with title, outline, and body.',
      source_url: 'https://github.com/federicodeponte/openblog',
      manifest_url: 'https://raw.githubusercontent.com/federicodeponte/openblog/main/floom.json',
      category: 'ai',
      author: 'federicodeponte',
      icon: 'B',
      featured: 1,
    },
    {
      id: 'hub_openslides',
      slug: 'openslides',
      name: 'OpenSlides',
      description: 'AI pitch deck generator. Turn a one-line idea into a structured slide outline.',
      source_url: 'https://github.com/federicodeponte/openslides',
      manifest_url:
        'https://raw.githubusercontent.com/federicodeponte/openslides/main/floom.json',
      category: 'ai',
      author: 'federicodeponte',
      icon: 'S',
      featured: 1,
    },
    {
      id: 'hub_url_scraper',
      slug: 'url-scraper',
      name: 'URL Scraper',
      description: 'Fetch any public URL and extract the main article text, title, and metadata.',
      source_url: 'https://github.com/floomhq/url-scraper',
      manifest_url: 'https://raw.githubusercontent.com/floomhq/url-scraper/main/floom.json',
      category: 'data',
      author: 'floomhq',
      icon: 'U',
      featured: 1,
    },
    {
      id: 'hub_text_summarizer',
      slug: 'text-summarizer',
      name: 'Text Summarizer',
      description:
        'Summarize any block of text into a configurable number of bullet points using an LLM.',
      source_url: 'https://github.com/floomhq/text-summarizer',
      manifest_url: 'https://raw.githubusercontent.com/floomhq/text-summarizer/main/floom.json',
      category: 'productivity',
      author: 'floomhq',
      icon: 'T',
      featured: 0,
    },
  ];
  const insertHub = db.prepare(
    `INSERT OR IGNORE INTO hub_entries
     (id, slug, name, description, source_url, manifest_url, category, author, icon, featured)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const s of seeds) {
    insertHub.run(
      s.id,
      s.slug,
      s.name,
      s.description,
      s.source_url,
      s.manifest_url,
      s.category,
      s.author,
      s.icon,
      s.featured,
    );
  }
}

// ---------- one-time hub seed correction ----------
// These entries were seeded before their real repos existed (or before they
// were known to be private). The cleanup is idempotent: only deletes the
// placeholder rows if they still point at the original broken source, and
// only sets is_private=1 on entries where it's still 0.
{
  // Drop placeholder seed entries whose repos never shipped a floom.json.
  // Guarded so we only delete the original bogus seeds, not a real entry a
  // user may have manually re-added under the same slug later.
  const placeholderSlugs: Array<{ slug: string; brokenSourcePrefix: string }> = [
    { slug: 'url-scraper', brokenSourcePrefix: 'https://github.com/floomhq/url-scraper' },
    {
      slug: 'text-summarizer',
      brokenSourcePrefix: 'https://github.com/floomhq/text-summarizer',
    },
  ];
  for (const { slug, brokenSourcePrefix } of placeholderSlugs) {
    const row = db
      .prepare('SELECT id, source_url FROM hub_entries WHERE slug = ?')
      .get(slug) as { id: string; source_url: string } | undefined;
    if (row && row.source_url && row.source_url.startsWith(brokenSourcePrefix)) {
      db.prepare('DELETE FROM hub_entries WHERE id = ?').run(row.id);
    }
  }

  // Flag known-private repos so hub-demo skips them cleanly.
  const privateSlugs = ['bulk-run-floom', 'transcript-analyzer'];
  for (const slug of privateSlugs) {
    db.prepare('UPDATE hub_entries SET is_private = 1 WHERE slug = ? AND is_private = 0').run(
      slug,
    );
  }
}

// ---------- hub social (votes + comments) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS hub_votes (
    id TEXT PRIMARY KEY,
    hub_entry_id TEXT NOT NULL REFERENCES hub_entries(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_votes_unique ON hub_votes(hub_entry_id, session_hash);

  CREATE TABLE IF NOT EXISTS hub_comments (
    id TEXT PRIMARY KEY,
    hub_entry_id TEXT NOT NULL REFERENCES hub_entries(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_hub_comments_entry ON hub_comments(hub_entry_id, created_at DESC);
`);

// ---------- notification webhooks ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS notification_webhooks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    url TEXT NOT NULL,
    events TEXT NOT NULL,
    enabled INTEGER DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_notification_webhooks_workspace ON notification_webhooks(workspace_id);
`);

// ---------- branding table ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS branding (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Seed default branding values (INSERT OR IGNORE, env vars override at read time).
{
  const defaults: Array<[string, string]> = [
    ['product_name', 'Floom Docker'],
    ['logo_text', 'Floom Docker'],
    ['logo_svg', ''],
    ['primary_color', '#059669'],
    ['background_color', '#fafaf7'],
  ];
  const insertBrand = db.prepare('INSERT OR IGNORE INTO branding (key, value) VALUES (?, ?)');
  for (const [k, v] of defaults) insertBrand.run(k, v);
}

// ---------- workflows (Phase 8) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    steps TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_workflows_workspace ON workflows(workspace_id);

  CREATE TABLE IF NOT EXISTS workflow_runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    current_step INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT '{}',
    pause_reason TEXT,
    error TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow ON workflow_runs(workflow_id, started_at DESC);
`);

// Seed one sample workflow per workspace the first time through, only if the
// workspace already has an app that looks like OpenBlog to call.
{
  const workspaces = db.prepare('SELECT id FROM workspaces').all() as { id: string }[];
  for (const ws of workspaces) {
    const existing = db
      .prepare('SELECT COUNT(*) as c FROM workflows WHERE workspace_id = ?')
      .get(ws.id) as { c: number };
    if (existing.c > 0) continue;

    const blogApp = db
      .prepare(
        `SELECT id FROM apps WHERE workspace_id = ? AND LOWER(name) LIKE '%openblog%' LIMIT 1`,
      )
      .get(ws.id) as { id: string } | undefined;
    if (!blogApp) continue;

    const sampleSteps = [
      {
        id: 'generate',
        type: 'app-call',
        name: 'Generate article',
        app_id: blogApp.id,
        action: 'generate',
        inputs: {
          url: '{{$.initial.url}}',
          keywords: '{{$.initial.keywords}}',
        },
      },
      {
        id: 'approve',
        type: 'human-approval',
        name: 'Approve the generated article',
        message: 'Review the article. Approve to continue, reject to stop.',
        input_schema: { approved: 'boolean' },
      },
    ];

    db.prepare(
      `INSERT INTO workflows (id, workspace_id, name, description, steps)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      `wf_seed_${ws.id}`,
      ws.id,
      'Article with approval',
      'Generate an article, pause for human approval, then (optionally) continue.',
      JSON.stringify(sampleSteps),
    );
  }
}

// ---------- users table (multi-user auth) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// On first boot: if no users exist and AUTH_PASSWORD is set, create a default admin.
{
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (userCount === 0) {
    const pw = process.env.AUTH_PASSWORD;
    if (pw && pw.trim().length > 0) {
      const hash = bcrypt.hashSync(pw, 10);
      db.prepare(
        'INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
      ).run('user_admin', 'Admin', null, hash, 'admin');
    }
  }
}

// ---------- runs user_id migration ----------
try {
  db.exec('ALTER TABLE runs ADD COLUMN user_id TEXT');
} catch {
  // column already exists
}

// ---------- alerts table (monitoring & observability) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    level TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT,
    app_id TEXT,
    resolved INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_workspace ON alerts(workspace_id, resolved, created_at DESC);
`);

// ---------- app icon_url migration ----------
try {
  db.exec('ALTER TABLE apps ADD COLUMN icon_url TEXT');
} catch {
  // column already exists
}

// ---------- documents summary migration ----------
try {
  db.exec('ALTER TABLE documents ADD COLUMN summary TEXT');
} catch {
  // column already exists
}

// ---------- knowledge_synthesis cache ----------
// One row per workspace. `data` is the full JSON blob returned by the
// synthesis service (see server/src/services/knowledge-synthesis.ts).
// Invalidated whenever a document is uploaded or deleted.
db.exec(`
  CREATE TABLE IF NOT EXISTS knowledge_synthesis (
    workspace_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

// ---------- engine graph: per-user node positions + app connections ----------
// The Engine page renders a draggable visual graph of the workspace's apps.
// Positions are per-user + per-workspace (two teammates can arrange the same
// workspace differently, positions don't bleed across workspaces).
// Connections are user-drawn "pipes" between apps; purely visual metadata,
// they do not run anything. Workflows remain the execution engine; this is
// just the map the user builds in their head made tangible.
db.exec(`
  CREATE TABLE IF NOT EXISTS app_node_positions (
    user_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    app_id TEXT NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, workspace_id, app_id)
  );

  CREATE TABLE IF NOT EXISTS app_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    source_app_id TEXT NOT NULL,
    target_app_id TEXT NOT NULL,
    label TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_app_connections_user_ws
    ON app_connections(user_id, workspace_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_app_connections_unique
    ON app_connections(user_id, workspace_id, source_app_id, target_app_id);
`);
