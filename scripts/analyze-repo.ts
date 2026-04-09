#!/usr/bin/env npx tsx
/**
 * analyze-repo.ts -- Clone and analyze discovered repos for Floom compatibility.
 *
 * For each repo in status=candidate:
 *   1. Clone to temp dir
 *   2. Find entry point (main.py, app.py, run.py, or first .py with def run/main)
 *   3. Parse function signatures (regex)
 *   4. Read requirements.txt
 *   5. Check for env var usage (secrets_needed)
 *   6. Score 0-100
 *
 * Usage:
 *   npx tsx scripts/analyze-repo.ts [--input scripts/discovered-repos.json] [--limit 50]
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// ---------------------------------------------------------------------------
// Types (matches discover-repos.ts)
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

const SCRIPTS_DIR = resolve(import.meta.dirname ?? __dirname ?? '/opt/floom-docker/scripts');
const INPUT_FILE = resolve(flag('input', resolve(SCRIPTS_DIR, 'discovered-repos.json')));
const LIMIT = parseInt(flag('limit', '50'), 10);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function loadRepos(): DiscoveredRepo[] {
  if (!existsSync(INPUT_FILE)) {
    console.error(`[analyze] Input file not found: ${INPUT_FILE}`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(INPUT_FILE, 'utf-8'));
}

function save(repos: DiscoveredRepo[]): void {
  writeFileSync(INPUT_FILE, JSON.stringify(repos, null, 2));
}

// Heavy GUI deps that make a repo unsuitable
const GUI_DEPS = new Set([
  'tkinter', 'pygame', 'kivy', 'wxpython', 'pyqt5', 'pyqt6',
  'pyside2', 'pyside6', 'pyglet', 'pygtk', 'electron',
]);

const HEAVY_DEPS = new Set([
  'playwright', 'selenium', 'tensorflow', 'torch', 'pytorch',
  'jax', 'detectron2', 'mmdet', 'paddlepaddle',
]);

// ---------------------------------------------------------------------------
// Clone repo
// ---------------------------------------------------------------------------

function cloneRepo(owner: string, repo: string): string | null {
  const tmpDir = mkdtempSync(join(tmpdir(), 'floom-analyze-'));
  try {
    execSync(
      `git clone --depth 1 --single-branch "https://github.com/${owner}/${repo}.git" "${tmpDir}/repo" 2>/dev/null`,
      { timeout: 60000, maxBuffer: 10 * 1024 * 1024 },
    );
    return join(tmpDir, 'repo');
  } catch {
    rmSync(tmpDir, { recursive: true, force: true });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Find entry point
// ---------------------------------------------------------------------------

const PRIORITY_FILES = ['main.py', 'app.py', 'run.py', 'cli.py', 'script.py', '__main__.py'];

function findEntryPoint(repoDir: string): { file: string; functions: string[]; hasTypeHints: boolean } | null {
  // Check priority files at root first
  for (const f of PRIORITY_FILES) {
    const fullPath = join(repoDir, f);
    if (existsSync(fullPath)) {
      const result = parsePythonFile(fullPath);
      if (result && result.functions.length > 0) {
        return { file: f, ...result };
      }
    }
  }

  // Scan root-level .py files
  const pyFiles = readdirSync(repoDir)
    .filter((f) => f.endsWith('.py') && !f.startsWith('test_') && f !== 'setup.py' && f !== 'conftest.py')
    .sort();

  for (const f of pyFiles) {
    if (PRIORITY_FILES.includes(f)) continue;
    const fullPath = join(repoDir, f);
    const result = parsePythonFile(fullPath);
    if (result && result.functions.length > 0) {
      return { file: f, ...result };
    }
  }

  // Check first-level subdirectories (src/, package dirs with __init__.py)
  const searchDirs = ['src'];
  try {
    const entries = readdirSync(repoDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && !['node_modules', 'tests', 'test', 'docs', 'examples', '.git', '__pycache__', 'venv', '.venv'].includes(e.name)) {
        const initPath = join(repoDir, e.name, '__init__.py');
        const mainPath = join(repoDir, e.name, '__main__.py');
        if (existsSync(initPath) || existsSync(mainPath)) {
          searchDirs.push(e.name);
        }
      }
    }
  } catch { /* skip */ }

  for (const dir of searchDirs) {
    const dirPath = join(repoDir, dir);
    if (!existsSync(dirPath)) continue;
    try {
      // Check __main__.py first in subdirs
      for (const pf of ['__main__.py', 'main.py', 'app.py', 'cli.py']) {
        const pfPath = join(dirPath, pf);
        if (existsSync(pfPath)) {
          const result = parsePythonFile(pfPath);
          if (result && result.functions.length > 0) {
            return { file: `${dir}/${pf}`, ...result };
          }
        }
      }
      // Then scan all .py files in the subdir
      const subFiles = readdirSync(dirPath).filter((f) => f.endsWith('.py') && !f.startsWith('test_'));
      for (const f of subFiles) {
        const result = parsePythonFile(join(dirPath, f));
        if (result && result.functions.length > 0) {
          return { file: `${dir}/${f}`, ...result };
        }
      }
    } catch { /* not a dir or no access */ }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Parse Python file (regex-based)
// ---------------------------------------------------------------------------

function parsePythonFile(filePath: string): { functions: string[]; hasTypeHints: boolean } | null {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }

  // Find function definitions with recognized names
  const funcRegex = /^def\s+(run|main|process|analyze|generate|execute|convert|transform|extract|scrape|fetch|parse|compute|calculate)\s*\(/gm;
  const functions: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = funcRegex.exec(content)) !== null) {
    if (!functions.includes(match[1])) {
      functions.push(match[1]);
    }
  }

  // Check for type hints
  const hasTypeHints = /def\s+\w+\s*\([^)]*:\s*\w+/.test(content);

  return { functions, hasTypeHints };
}

// ---------------------------------------------------------------------------
// Parse requirements.txt
// ---------------------------------------------------------------------------

function parseRequirements(repoDir: string): string[] {
  const reqPath = join(repoDir, 'requirements.txt');
  if (!existsSync(reqPath)) return [];
  try {
    const content = readFileSync(reqPath, 'utf-8');
    return content
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('-'))
      .map((line) => line.split(/[>=<!\[;]/)[0].trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Find env var references (secrets)
// ---------------------------------------------------------------------------

function findSecrets(repoDir: string): string[] {
  const secrets = new Set<string>();
  const files = readdirSync(repoDir).filter((f) => f.endsWith('.py'));

  for (const f of files) {
    try {
      const content = readFileSync(join(repoDir, f), 'utf-8');
      // os.environ['KEY'] or os.environ.get('KEY')
      const envRegex = /os\.environ(?:\.get)?\s*\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g;
      let match: RegExpExecArray | null;
      while ((match = envRegex.exec(content)) !== null) {
        secrets.add(match[1]);
      }
      // os.getenv('KEY')
      const getenvRegex = /os\.getenv\s*\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g;
      while ((match = getenvRegex.exec(content)) !== null) {
        secrets.add(match[1]);
      }
      // os.environ['KEY']
      const envBracketRegex = /os\.environ\s*\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g;
      while ((match = envBracketRegex.exec(content)) !== null) {
        secrets.add(match[1]);
      }
    } catch { /* skip */ }
  }

  return [...secrets];
}

// ---------------------------------------------------------------------------
// Read README excerpt
// ---------------------------------------------------------------------------

function getReadmeExcerpt(repoDir: string): string {
  const names = ['README.md', 'README.rst', 'README.txt', 'README'];
  for (const name of names) {
    const path = join(repoDir, name);
    if (existsSync(path)) {
      try {
        const content = readFileSync(path, 'utf-8');
        // Get first meaningful paragraph (skip badges, titles)
        const lines = content.split('\n');
        const paragraphs: string[] = [];
        let current = '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) {
            if (current) {
              paragraphs.push(current);
              current = '';
            }
          } else if (
            !trimmed.startsWith('#') &&
            !trimmed.startsWith('![') &&
            !trimmed.startsWith('[![') &&
            !trimmed.startsWith('<img') &&
            !trimmed.startsWith('<p') &&
            !trimmed.startsWith('<div') &&
            !trimmed.startsWith('---') &&
            !trimmed.startsWith('===') &&
            !trimmed.startsWith('|') &&
            !/^<[a-z]/.test(trimmed) &&
            trimmed.length > 20
          ) {
            current += (current ? ' ' : '') + trimmed;
          }
        }
        if (current) paragraphs.push(current);
        // Strip leftover markdown formatting
        let excerpt = paragraphs[0] || '';
        excerpt = excerpt
          .replace(/\*\*([^*]+)\*\*/g, '$1')  // bold
          .replace(/\*([^*]+)\*/g, '$1')       // italic
          .replace(/`([^`]+)`/g, '$1')         // inline code
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')  // links
          .replace(/<[^>]+>/g, '')              // HTML tags
          .trim();
        return excerpt.slice(0, 300);
      } catch { /* skip */ }
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Score
// ---------------------------------------------------------------------------

function scoreRepo(
  entry: DiscoveredRepo,
  entryPoint: { file: string; functions: string[]; hasTypeHints: boolean } | null,
  deps: string[],
  secrets: string[],
  readmeExcerpt: string,
): number {
  let score = 0;

  // Has a clear entry function (40 points)
  if (entryPoint && entryPoint.functions.length > 0) {
    score += 40;
  }

  // Has requirements.txt (10 points)
  if (deps.length > 0) {
    score += 10;
  }

  // Has README with description (10 points)
  if (readmeExcerpt.length > 30) {
    score += 10;
  }

  // Function has type hints (10 points)
  if (entryPoint?.hasTypeHints) {
    score += 10;
  }

  // Repo has >5 stars (10 points)
  if (entry.stars > 5) {
    score += 10;
  }

  // No heavy GUI deps (20 points)
  const hasGui = deps.some((d) => GUI_DEPS.has(d));
  const hasHeavy = deps.some((d) => HEAVY_DEPS.has(d));
  if (!hasGui && !hasHeavy) {
    score += 20;
  } else if (hasHeavy && !hasGui) {
    score += 10; // heavy ML is borderline, partial credit
  }

  // Has floom.json (bonus: we know it works)
  if (entry.has_floom_json) {
    score = Math.max(score, 80); // At least 80 if it already has floom.json
  }

  return score;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const repos = loadRepos();
  const candidates = repos.filter((r) => r.status === 'candidate');
  console.log(`[analyze] ${candidates.length} candidates to analyze (limit ${LIMIT})`);

  let analyzed = 0;
  let skipped = 0;

  for (const entry of candidates) {
    if (analyzed >= LIMIT) break;

    console.log(`\n[analyze] ${entry.owner}/${entry.repo} (${entry.stars}*)...`);

    // Clone
    const repoDir = cloneRepo(entry.owner, entry.repo);
    if (!repoDir) {
      entry.status = 'skipped';
      entry.skip_reason = 'clone_failed';
      skipped++;
      console.log(`  [skip] clone failed`);
      continue;
    }

    try {
      // Find entry point
      const entryPoint = findEntryPoint(repoDir);

      // Parse deps
      const deps = parseRequirements(repoDir);

      // Find secrets
      const secrets = findSecrets(repoDir);

      // README
      const readmeExcerpt = getReadmeExcerpt(repoDir);

      // Score
      const score = scoreRepo(entry, entryPoint, deps, secrets, readmeExcerpt);

      // Update entry
      entry.entry_point = entryPoint?.file || '';
      entry.functions = entryPoint?.functions || [];
      entry.dependencies = deps;
      entry.secrets_needed = secrets;
      entry.has_type_hints = entryPoint?.hasTypeHints || false;
      entry.readme_excerpt = readmeExcerpt || entry.description;
      entry.score = score;
      entry.status = 'analyzed';
      analyzed++;

      console.log(`  entry_point=${entry.entry_point} functions=${entry.functions.join(',')} score=${score}`);
      console.log(`  deps=${deps.length} secrets=${secrets.length} type_hints=${entry.has_type_hints}`);
    } finally {
      // Clean up temp dir (parent of repoDir)
      const parentDir = join(repoDir, '..');
      rmSync(parentDir, { recursive: true, force: true });
    }

    // Rate limit
    await sleep(1000);
  }

  save(repos);
  console.log(`\n[analyze] Done. Analyzed: ${analyzed}, Skipped: ${skipped}`);
  console.log(`[analyze] Score distribution:`);
  const analyzedRepos = repos.filter((r) => r.status === 'analyzed');
  const buckets: Record<string, number> = { '0-20': 0, '21-40': 0, '41-60': 0, '61-80': 0, '81-100': 0 };
  for (const r of analyzedRepos) {
    const s = r.score ?? 0;
    if (s <= 20) buckets['0-20']++;
    else if (s <= 40) buckets['21-40']++;
    else if (s <= 60) buckets['41-60']++;
    else if (s <= 80) buckets['61-80']++;
    else buckets['81-100']++;
  }
  for (const [range, count] of Object.entries(buckets)) {
    console.log(`  ${range}: ${count}`);
  }
}

main().catch((err) => {
  console.error('[analyze] Fatal error:', err);
  process.exit(1);
});
