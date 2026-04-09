import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { newSecretId, newVersionId, newWorkspaceId } from './lib/ids.js';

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
