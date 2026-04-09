#!/usr/bin/env npx tsx
/**
 * generate-wrapper.ts -- Generate floom.json + app.py wrapper for analyzed repos.
 *
 * Takes repos with status=analyzed and score >= min-score, generates wrapper
 * files into scripts/staging/<owner>-<repo>/.
 *
 * Usage:
 *   npx tsx scripts/generate-wrapper.ts [--min-score 60] [--input scripts/discovered-repos.json]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

interface FloomInput {
  name: string;
  type: 'text' | 'number' | 'boolean' | 'textarea';
  label: string;
  required: boolean;
}

interface FloomOutput {
  name: string;
  type: 'json' | 'text';
  label: string;
}

interface FloomManifest {
  name: string;
  description: string;
  manifest_version: '1.0';
  inputs: FloomInput[];
  outputs: FloomOutput[];
  python_dependencies?: string[];
  secrets_needed?: string[];
}

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
function flag(name: string, fallback: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const MIN_SCORE = parseInt(flag('min-score', '60'), 10);
const SCRIPTS_DIR = resolve(import.meta.dirname ?? __dirname ?? '/opt/floom-docker/scripts');
const INPUT_FILE = resolve(flag('input', resolve(SCRIPTS_DIR, 'discovered-repos.json')));
const STAGING_DIR = resolve(SCRIPTS_DIR, 'staging');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function loadRepos(): DiscoveredRepo[] {
  if (!existsSync(INPUT_FILE)) {
    console.error(`[wrapper] Input file not found: ${INPUT_FILE}`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(INPUT_FILE, 'utf-8'));
}

function save(repos: DiscoveredRepo[]): void {
  writeFileSync(INPUT_FILE, JSON.stringify(repos, null, 2));
}

function slug(owner: string, repo: string): string {
  return `${owner}-${repo}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').slice(0, 60);
}

function titleCase(s: string): string {
  return s
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Generate floom.json from discovered metadata
// ---------------------------------------------------------------------------

function generateManifest(entry: DiscoveredRepo): FloomManifest {
  const name = titleCase(entry.repo);
  const description = entry.readme_excerpt || entry.description || `${name} - auto-wrapped from GitHub`;

  // Generate inputs from function name hints
  const inputs: FloomInput[] = [];

  // Default: add a text input for the main function
  if (entry.functions.length > 0) {
    const mainFunc = entry.functions[0];
    if (['run', 'main', 'process', 'execute'].includes(mainFunc)) {
      inputs.push({
        name: 'input',
        type: 'text',
        label: 'Input',
        required: true,
      });
    } else if (['analyze', 'parse', 'extract'].includes(mainFunc)) {
      inputs.push({
        name: 'text',
        type: 'textarea',
        label: 'Text to analyze',
        required: true,
      });
    } else if (['convert', 'transform'].includes(mainFunc)) {
      inputs.push({
        name: 'input',
        type: 'text',
        label: 'Input value',
        required: true,
      });
      inputs.push({
        name: 'format',
        type: 'text',
        label: 'Output format',
        required: false,
      });
    } else if (['scrape', 'fetch'].includes(mainFunc)) {
      inputs.push({
        name: 'url',
        type: 'text',
        label: 'URL',
        required: true,
      });
    } else if (['generate', 'compute', 'calculate'].includes(mainFunc)) {
      inputs.push({
        name: 'input',
        type: 'text',
        label: 'Input',
        required: true,
      });
    }
  }

  // Fallback: at least one input
  if (inputs.length === 0) {
    inputs.push({
      name: 'input',
      type: 'text',
      label: 'Input',
      required: true,
    });
  }

  const outputs: FloomOutput[] = [
    {
      name: 'result',
      type: 'json',
      label: 'Result',
    },
  ];

  const manifest: FloomManifest = {
    name,
    description: description.slice(0, 500),
    manifest_version: '1.0',
    inputs,
    outputs,
  };

  if (entry.dependencies.length > 0) {
    manifest.python_dependencies = entry.dependencies;
  }

  if (entry.secrets_needed && entry.secrets_needed.length > 0) {
    manifest.secrets_needed = entry.secrets_needed;
  }

  return manifest;
}

// ---------------------------------------------------------------------------
// Generate app.py wrapper
// ---------------------------------------------------------------------------

function generateAppPy(entry: DiscoveredRepo, manifest: FloomManifest): string {
  const funcName = entry.functions[0] || 'run';
  const entryPoint = entry.entry_point || 'main.py';
  const moduleName = entryPoint.replace(/\.py$/, '').replace(/\//g, '.');

  const inputNames = manifest.inputs.map((i) => i.name);
  const inputArgs = inputNames.map((n) => `inputs.get("${n}", "")`).join(', ');

  return `"""
Auto-generated Floom wrapper for ${entry.owner}/${entry.repo}
Source: ${entry.url}
"""
import json
import sys
import os

# Add repo root to path so we can import the original module
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

def run(inputs: dict) -> dict:
    """Wrapper that calls the original ${funcName}() function."""
    try:
        from ${moduleName} import ${funcName}
        result = ${funcName}(${inputArgs})
        if isinstance(result, dict):
            return result
        return {"result": result}
    except Exception as e:
        return {"error": str(e)}
`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const repos = loadRepos();
  const eligible = repos.filter(
    (r) => r.status === 'analyzed' && (r.score ?? 0) >= MIN_SCORE,
  );

  console.log(`[wrapper] ${eligible.length} repos with score >= ${MIN_SCORE}`);
  mkdirSync(STAGING_DIR, { recursive: true });

  let wrapped = 0;

  for (const entry of eligible) {
    const dirName = slug(entry.owner, entry.repo);
    const outDir = join(STAGING_DIR, dirName);
    mkdirSync(outDir, { recursive: true });

    // Generate manifest
    const manifest = generateManifest(entry);
    writeFileSync(join(outDir, 'floom.json'), JSON.stringify(manifest, null, 2));

    // Generate wrapper (only for repos without floom.json)
    if (!entry.has_floom_json) {
      const appPy = generateAppPy(entry, manifest);
      writeFileSync(join(outDir, 'app.py'), appPy);
    }

    entry.status = 'wrapped';
    wrapped++;
    console.log(`  [+] ${dirName} -> ${outDir}`);
  }

  save(repos);
  console.log(`\n[wrapper] Done. Generated wrappers for ${wrapped} repos.`);
}

main();
