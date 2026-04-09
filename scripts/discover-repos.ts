#!/usr/bin/env npx tsx
/**
 * discover-repos.ts -- Search GitHub for repos that are good Floom app candidates.
 *
 * Strategies:
 *   1. Repos with floom.json at root (code search)
 *   2. Python tool/script repos by topic and keyword (repo search)
 *
 * Usage:
 *   npx tsx scripts/discover-repos.ts --limit 100 --min-stars 5
 */

import { execSync } from 'node:child_process';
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
}

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function flag(name: string, fallback: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const LIMIT = parseInt(flag('limit', '100'), 10);
const MIN_STARS = parseInt(flag('min-stars', '5'), 10);
const SCRIPTS_DIR = resolve(import.meta.dirname ?? __dirname ?? '/opt/floom-docker/scripts');
const OUT_FILE = resolve(SCRIPTS_DIR, 'discovered-repos.json');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function loadExisting(): DiscoveredRepo[] {
  if (!existsSync(OUT_FILE)) return [];
  try {
    return JSON.parse(readFileSync(OUT_FILE, 'utf-8'));
  } catch {
    return [];
  }
}

function save(repos: DiscoveredRepo[]): void {
  writeFileSync(OUT_FILE, JSON.stringify(repos, null, 2));
}

function repoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`.toLowerCase();
}

// ---------------------------------------------------------------------------
// GitHub API helpers
// ---------------------------------------------------------------------------

interface GHRepoItem {
  full_name: string;
  name: string;
  owner: { login: string };
  description: string | null;
  html_url: string;
  stargazers_count: number;
  language: string | null;
  fork: boolean;
  archived: boolean;
  pushed_at: string;
  size: number; // KB
}

/**
 * Search GitHub repos via REST API. Rate-limited to 30 searches/min.
 */
async function searchRepos(query: string, perPage: number = 30): Promise<GHRepoItem[]> {
  const encoded = encodeURIComponent(query);
  const endpoint = `search/repositories?q=${encoded}&sort=stars&order=desc&per_page=${perPage}`;
  try {
    const raw = execSync(
      `gh api "${endpoint}" --jq '.items' 2>/dev/null`,
      { maxBuffer: 10 * 1024 * 1024 },
    ).toString();
    return JSON.parse(raw) as GHRepoItem[];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Strategy 1: repos with floom.json (code search -> repo list)
// ---------------------------------------------------------------------------

async function discoverFloomRepos(): Promise<GHRepoItem[]> {
  console.log('[discover] Strategy 1: code search for floom.json...');
  try {
    // gh search code returns matching files; extract unique repos
    const raw = execSync(
      `gh search code "manifest_version" --filename floom.json --json repository --limit 50 2>/dev/null`,
      { maxBuffer: 5 * 1024 * 1024 },
    ).toString();
    const items = JSON.parse(raw) as Array<{ repository: { nameWithOwner: string } }>;
    const uniqueRepos = [...new Set(items.map((i) => i.repository.nameWithOwner))];
    console.log(`  Found ${uniqueRepos.length} repos with floom.json`);

    // Fetch full repo info for each
    const results: GHRepoItem[] = [];
    for (const fullName of uniqueRepos) {
      await sleep(1000);
      try {
        const raw = execSync(
          `gh api "repos/${fullName}" 2>/dev/null`,
          { maxBuffer: 1024 * 1024 },
        ).toString();
        const repo = JSON.parse(raw) as GHRepoItem;
        results.push(repo);
      } catch { /* skip private/deleted */ }
    }
    return results;
  } catch (err) {
    console.warn('[discover] Strategy 1 failed:', (err as Error).message);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Strategy 2: Python tool/script repos by topic and keyword
// ---------------------------------------------------------------------------

async function discoverPythonRepos(limit: number): Promise<GHRepoItem[]> {
  console.log('[discover] Strategy 2: Python repos by topic/keyword...');

  // Each query targets repos likely to have a clear entry point.
  // GitHub repo search supports: language, topic, stars, pushed, fork filters.
  const cutoffDate = new Date();
  cutoffDate.setFullYear(cutoffDate.getFullYear() - 2);
  const cutoff = cutoffDate.toISOString().slice(0, 10);

  const queries = [
    // Topic-based: known good categories
    `language:python stars:>${MIN_STARS} topic:cli-tool pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} topic:automation pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} topic:python-script pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} topic:ai-agent pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} topic:tool pushed:>${cutoff} fork:false`,
    // Keyword-based: likely tools/scripts
    `language:python stars:>${MIN_STARS} "python tool" pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} "cli" topic:python pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} "converter" pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} "scraper" topic:python pushed:>${cutoff} fork:false`,
    `language:python stars:>${MIN_STARS} "analyzer" topic:python pushed:>${cutoff} fork:false`,
  ];

  const all: GHRepoItem[] = [];
  const seen = new Set<string>();

  for (const q of queries) {
    if (all.length >= limit) break;

    await sleep(2500); // Rate limit: 30 searches/min
    const perPage = Math.min(30, limit - all.length + 10); // fetch a few extra to account for dupes
    const items = await searchRepos(q, perPage);

    let newCount = 0;
    for (const item of items) {
      const key = item.full_name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        all.push(item);
        newCount++;
      }
    }
    console.log(`  query: "${q.slice(0, 70)}..." -> ${items.length} results, ${newCount} new (total: ${all.length})`);
  }

  return all.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------

function shouldSkip(item: GHRepoItem): string | null {
  if (item.fork) return 'fork';
  if (item.archived) return 'archived';
  if (item.size > 100 * 1024) return 'too_large_>100MB';
  const twoYearsAgo = new Date();
  twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
  if (item.pushed_at && new Date(item.pushed_at) < twoYearsAgo) return 'stale_>2y';
  if (item.stargazers_count < MIN_STARS) return 'low_stars';
  if (!item.description) return 'no_description';
  return null;
}

// ---------------------------------------------------------------------------
// Quick check: README exists
// ---------------------------------------------------------------------------

function hasReadme(owner: string, repo: string): boolean {
  try {
    execSync(
      `gh api "repos/${owner}/${repo}/readme" --jq '.name' 2>/dev/null`,
      { timeout: 10000 },
    );
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Quick check: floom.json exists
// ---------------------------------------------------------------------------

function hasFloomJson(owner: string, repo: string): boolean {
  try {
    const result = execSync(
      `gh api "repos/${owner}/${repo}/contents/floom.json" --jq '.name' 2>/dev/null`,
      { timeout: 10000 },
    ).toString().trim();
    return result === 'floom.json';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log(`[discover] Starting discovery (limit=${LIMIT}, min-stars=${MIN_STARS})`);
  const existing = loadExisting();
  const existingKeys = new Set(existing.map((r) => repoKey(r.owner, r.repo)));
  console.log(`[discover] ${existing.length} repos already in ${OUT_FILE}`);

  // Strategy 1: floom ecosystem repos
  const floomItems = await discoverFloomRepos();
  await sleep(3000);

  // Strategy 2: Python tool repos
  const pythonItems = await discoverPythonRepos(LIMIT);

  // Merge all, floom repos first
  const allItems: GHRepoItem[] = [];
  const allKeys = new Set<string>();
  for (const item of [...floomItems, ...pythonItems]) {
    const key = item.full_name.toLowerCase();
    if (!allKeys.has(key)) {
      allKeys.add(key);
      allItems.push(item);
    }
  }

  console.log(`[discover] ${allItems.length} unique repos from all searches`);

  let added = 0;
  let skipped = 0;
  const repos = [...existing];

  for (const item of allItems) {
    if (added >= LIMIT) break;

    const key = repoKey(item.owner.login, item.name);
    if (existingKeys.has(key)) continue;

    const skipReason = shouldSkip(item);
    if (skipReason) {
      skipped++;
      continue;
    }

    // Check README
    await sleep(1500);
    if (!hasReadme(item.owner.login, item.name)) {
      skipped++;
      continue;
    }

    // Check if repo already has floom.json
    await sleep(1500);
    const floom = hasFloomJson(item.owner.login, item.name);

    const entry: DiscoveredRepo = {
      owner: item.owner.login,
      repo: item.name,
      description: item.description || '',
      url: item.html_url,
      stars: item.stargazers_count,
      language: item.language || 'Python',
      has_floom_json: floom,
      entry_point: '',
      functions: [],
      dependencies: [],
      status: 'candidate',
      discovered_at: new Date().toISOString(),
    };

    repos.push(entry);
    existingKeys.add(key);
    added++;
    console.log(`  [+] ${item.full_name} (${item.stargazers_count}*) floom=${floom} lang=${item.language}`);
  }

  save(repos);
  console.log(`\n[discover] Done. Added ${added}, skipped ${skipped}. Total in file: ${repos.length}`);
}

main().catch((err) => {
  console.error('[discover] Fatal error:', err);
  process.exit(1);
});
