#!/usr/bin/env npx tsx
/**
 * register-hub-entry.ts -- Register analyzed repos as hub entries on docker.floom.dev.
 *
 * For repos WITH floom.json:  manifest_url points to raw.githubusercontent.com -> auto-demo builds
 * For repos WITHOUT floom.json: manifest_url = GitHub repo URL -> no auto-demo (parseManifestUrl skips it)
 *
 * Usage:
 *   npx tsx scripts/register-hub-entry.ts [--input scripts/discovered-repos.json] [--min-score 60] [--max 50] [--dry-run]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DiscoveredRepo {
  owner: string;
  repo: string;
  description: string;
  url: string;
  stars: number;
  language: string;
  has_floom_json: boolean;
  entry_point: string;
  functions: string[];
  dependencies: string[];
  status: 'candidate' | 'analyzed' | 'wrapped' | 'registered' | 'skipped';
  discovered_at: string;
  score?: number;
  skip_reason?: string;
  secrets_needed?: string[];
  has_type_hints?: boolean;
  readme_excerpt?: string;
}

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function flag(name: string, fallback: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const hasFlag = (name: string) => args.includes(`--${name}`);

const SCRIPTS_DIR = resolve(import.meta.dirname ?? __dirname ?? '/opt/floom-docker/scripts');
const INPUT_FILE = resolve(flag('input', resolve(SCRIPTS_DIR, 'discovered-repos.json')));
const MIN_SCORE = parseInt(flag('min-score', '60'), 10);
const MAX_ENTRIES = parseInt(flag('max', '50'), 10);
const DRY_RUN = hasFlag('dry-run');

const HUB_URL = 'https://docker.floom.dev';
const PASSWORD = 'tYwCtsPVfd3obnQ7M6OVA';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function loadRepos(): DiscoveredRepo[] {
  if (!existsSync(INPUT_FILE)) {
    console.error(`[register] Input file not found: ${INPUT_FILE}`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(INPUT_FILE, 'utf-8'));
}

function save(repos: DiscoveredRepo[]): void {
  writeFileSync(INPUT_FILE, JSON.stringify(repos, null, 2));
}

function makeSlug(owner: string, repo: string): string {
  return `${owner}-${repo}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

function titleCase(s: string): string {
  return s.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function categorize(entry: DiscoveredRepo): string {
  const desc = `${entry.description} ${entry.repo}`.toLowerCase();
  const deps = entry.dependencies.map((d) => d.toLowerCase());

  if (deps.some((d) => ['openai', 'langchain', 'transformers', 'anthropic', 'groq'].includes(d))) return 'ai';
  if (desc.includes('ai') || desc.includes('llm') || desc.includes('gpt') || desc.includes('machine learning')) return 'ai';
  if (deps.some((d) => ['pandas', 'numpy', 'scipy', 'matplotlib'].includes(d))) return 'data';
  if (desc.includes('data') || desc.includes('csv') || desc.includes('analytics')) return 'data';
  if (deps.some((d) => ['requests', 'httpx', 'aiohttp', 'beautifulsoup4', 'scrapy'].includes(d))) return 'web';
  if (desc.includes('scrape') || desc.includes('api') || desc.includes('web')) return 'web';
  if (desc.includes('devtool') || desc.includes('developer') || desc.includes('lint')) return 'devtools';
  if (desc.includes('automat') || desc.includes('pipeline') || desc.includes('workflow')) return 'automation';
  return 'tools';
}

function firstLetter(s: string): string {
  return (s[0] || 'T').toUpperCase();
}

// ---------------------------------------------------------------------------
// Auth: login and get session cookie
// ---------------------------------------------------------------------------

async function login(): Promise<string> {
  const resp = await fetch(`${HUB_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
    redirect: 'manual',
  });

  if (!resp.ok) {
    throw new Error(`Login failed: ${resp.status} ${await resp.text()}`);
  }

  // Extract Set-Cookie header
  const setCookie = resp.headers.get('set-cookie');
  if (!setCookie) {
    throw new Error('Login succeeded but no Set-Cookie header');
  }

  // Parse cookie value
  const match = setCookie.match(/floom_session=([^;]+)/);
  if (!match) {
    throw new Error('Set-Cookie header does not contain floom_session');
  }

  return `floom_session=${match[1]}`;
}

// ---------------------------------------------------------------------------
// Check if slug already exists
// ---------------------------------------------------------------------------

async function slugExists(slug: string): Promise<boolean> {
  try {
    const resp = await fetch(`${HUB_URL}/api/hub/${slug}`);
    return resp.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Register hub entry
// ---------------------------------------------------------------------------

async function registerEntry(
  cookie: string,
  entry: DiscoveredRepo,
): Promise<{ ok: boolean; error?: string }> {
  const entrySlug = makeSlug(entry.owner, entry.repo);

  // Build manifest_url:
  // - For repos with floom.json: point to raw.githubusercontent.com (triggers auto-demo)
  // - For repos without: use the GitHub repo URL (won't trigger auto-demo)
  let manifestUrl: string;
  if (entry.has_floom_json) {
    manifestUrl = `https://raw.githubusercontent.com/${entry.owner}/${entry.repo}/HEAD/floom.json`;
  } else {
    // Use the GitHub URL as a placeholder. parseManifestUrl in hub-demo.ts
    // returns null for non-raw.githubusercontent.com URLs, so no build triggers.
    manifestUrl = entry.url;
  }

  const name = titleCase(entry.repo);
  let rawDesc = entry.readme_excerpt || entry.description || `${name} - Python tool from GitHub`;
  // Strip markdown/HTML
  rawDesc = rawDesc
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
  const description = rawDesc.slice(0, 500);
  const category = categorize(entry);

  const body = {
    slug: entrySlug,
    name,
    description,
    source_url: entry.url,
    manifest_url: manifestUrl,
    category,
    author: entry.owner,
    icon: firstLetter(entry.repo),
    featured: 0,
  };

  if (DRY_RUN) {
    console.log(`  [dry-run] Would POST:`, JSON.stringify(body, null, 2));
    return { ok: true };
  }

  const resp = await fetch(`${HUB_URL}/api/hub`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': cookie,
    },
    body: JSON.stringify(body),
  });

  const data = await resp.json().catch(() => ({})) as Record<string, unknown>;

  if (resp.status === 409) {
    // Already exists
    return { ok: true, error: 'already_exists' };
  }

  if (!resp.ok) {
    return { ok: false, error: `${resp.status}: ${JSON.stringify(data)}` };
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const repos = loadRepos();

  // Find repos eligible for registration
  // Accept both 'wrapped' and 'analyzed' status with sufficient score
  const eligible = repos.filter(
    (r) =>
      (r.status === 'wrapped' || r.status === 'analyzed') &&
      (r.score ?? 0) >= MIN_SCORE,
  );

  console.log(`[register] ${eligible.length} repos eligible (score >= ${MIN_SCORE}, max ${MAX_ENTRIES})`);

  if (eligible.length === 0) {
    console.log('[register] Nothing to register.');
    return;
  }

  // Sort by score descending
  eligible.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const batch = eligible.slice(0, MAX_ENTRIES);

  // Login
  let cookie = '';
  if (!DRY_RUN) {
    console.log('[register] Logging in...');
    cookie = await login();
    console.log('[register] Logged in.');
  }

  let registered = 0;
  let skippedExisting = 0;
  let failed = 0;

  for (const entry of batch) {
    const entrySlug = makeSlug(entry.owner, entry.repo);
    console.log(`\n[register] ${entry.owner}/${entry.repo} -> ${entrySlug} (score=${entry.score})`);

    // Check if already exists in hub
    if (!DRY_RUN) {
      const exists = await slugExists(entrySlug);
      if (exists) {
        entry.status = 'registered';
        skippedExisting++;
        console.log(`  [skip] already in hub`);
        continue;
      }
    }

    const result = await registerEntry(cookie, entry);
    if (result.ok) {
      entry.status = 'registered';
      registered++;
      if (result.error === 'already_exists') {
        console.log(`  [ok] already existed`);
      } else {
        console.log(`  [ok] registered`);
      }
    } else {
      failed++;
      console.log(`  [fail] ${result.error}`);
    }

    // Rate limit
    await sleep(2000);
  }

  save(repos);
  console.log(`\n[register] Done. Registered: ${registered}, Already existed: ${skippedExisting}, Failed: ${failed}`);
}

main().catch((err) => {
  console.error('[register] Fatal error:', err);
  process.exit(1);
});
