#!/usr/bin/env npx tsx
/**
 * audit-runs.ts -- Actually run every app in the workspace and check the output.
 *
 * Most QA scripts only poke HTTP endpoints and assert 200. This script:
 *   1. Logs into the server
 *   2. Lists the user's apps
 *   3. For each active app, picks the first runnable action and synthesizes
 *      plausible inputs from the manifest (url/text/number/enum/boolean/etc.)
 *   4. Dispatches a run, then polls /api/apps/:id/runs/:runId until it finishes
 *      (or times out after RUN_TIMEOUT_MS)
 *   5. Classifies each app: pass / fail / slow / silent-failure
 *      - silent-failure = HTTP 200 / status=success but the output is empty or
 *        trivially short (we treat <20 bytes across the whole output payload
 *        as "nothing meaningful happened")
 *   6. Writes a human-readable report to stdout and an optional --out file
 *   7. Exits non-zero if any app silent-failed
 *
 * Usage:
 *   npx tsx scripts/audit-runs.ts \
 *     --base http://localhost:3150 \
 *     --password $AUTH_PASSWORD \
 *     --out /tmp/audit-runs-report.txt
 */

import { writeFileSync } from 'node:fs';

// ---------- CLI args ----------
type Args = {
  base: string;
  password: string;
  out?: string;
  timeoutMs: number;
  onlyPublished: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: process.env.FLOOM_BASE_URL || 'http://localhost:3150',
    password: process.env.AUTH_PASSWORD || process.env.FLOOM_PASSWORD || '',
    out: undefined,
    timeoutMs: 60_000,
    onlyPublished: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') args.base = argv[++i];
    else if (a === '--password') args.password = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--timeout') args.timeoutMs = Number(argv[++i]);
    else if (a === '--only-published') args.onlyPublished = true;
  }
  if (!args.password) {
    console.error('error: --password or AUTH_PASSWORD env var required');
    process.exit(2);
  }
  return args;
}

// ---------- types ----------
type InputSpec = {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'url' | 'number' | 'enum' | 'boolean' | 'date' | 'file';
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  options?: string[];
};

type ActionSpec = {
  label: string;
  inputs: InputSpec[];
  outputs: unknown[];
  description?: string;
};

type Manifest = {
  name: string;
  description?: string;
  actions: Record<string, ActionSpec>;
};

type AppSummary = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  manifest: Manifest;
  published_slug: string | null;
  public_access: number;
};

type RunRow = {
  id: string;
  app_id: string;
  action: string;
  inputs: Record<string, unknown> | null;
  outputs: Record<string, unknown> | null;
  logs: string | null;
  status: 'pending' | 'running' | 'success' | 'error' | 'timeout';
  error: string | null;
  duration_ms: number | null;
  started_at: string | null;
  finished_at: string | null;
};

type Classification = 'pass' | 'fail' | 'slow' | 'silent-failure' | 'timeout' | 'skipped';

type Report = {
  app_id: string;
  app_name: string;
  action: string;
  classification: Classification;
  http_status: number;
  status: string;
  duration_ms: number | null;
  output_size: number;
  output_preview: string;
  error: string | null;
  note: string | null;
};

// ---------- synthetic input generation ----------
function synthInput(spec: InputSpec): unknown | undefined {
  if (spec.default !== undefined) return spec.default;
  switch (spec.type) {
    case 'url':
      return 'https://example.com';
    case 'number':
      return 1;
    case 'boolean':
      return false;
    case 'date':
      return new Date().toISOString().slice(0, 10);
    case 'enum':
      return spec.options && spec.options.length > 0 ? spec.options[0] : undefined;
    case 'file':
      // Can't easily synth files; skip and let required-check flag it.
      return undefined;
    case 'textarea': {
      // Some apps expect "one per line" lists; a short 3-line list is safer than a sentence.
      const hint = (spec.label || spec.name || '').toLowerCase();
      if (hint.includes('keyword')) return 'marketing\nstartup\nanalytics';
      if (hint.includes('product')) return 'widget\nwidget pro\nwidget enterprise';
      if (hint.includes('email')) return 'hello@example.com';
      return 'Sample test content for the Floom audit run.';
    }
    case 'text':
    default: {
      const hint = (spec.label || spec.name || '').toLowerCase();
      if (hint.includes('email')) return 'audit@example.com';
      if (hint.includes('company')) return 'Floom Audit Co';
      if (hint.includes('name')) return 'Floom Audit';
      if (hint.includes('industry')) return 'Software';
      if (hint.includes('topic')) return 'audit test';
      if (hint.includes('query') || hint.includes('question'))
        return 'What is Floom?';
      return 'Floom audit test input';
    }
  }
}

function buildInputs(action: ActionSpec): {
  inputs: Record<string, unknown>;
  skipReason: string | null;
} {
  const inputs: Record<string, unknown> = {};
  for (const spec of action.inputs) {
    if (spec.type === 'file' && spec.required) {
      return {
        inputs,
        skipReason: `required file input "${spec.name}" (audit can't synthesize files)`,
      };
    }
    const v = synthInput(spec);
    if (v !== undefined) inputs[spec.name] = v;
    else if (spec.required) {
      return {
        inputs,
        skipReason: `required input "${spec.name}" has no synthesizable value`,
      };
    }
  }
  return { inputs, skipReason: null };
}

// ---------- http helpers ----------
async function login(base: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    throw new Error(`login failed: ${res.status} ${await res.text()}`);
  }
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('login succeeded but no Set-Cookie header');
  // Extract just the cookie name=value, discard attributes
  const cookie = setCookie.split(';')[0];
  return cookie;
}

async function listApps(base: string, cookie: string): Promise<AppSummary[]> {
  const res = await fetch(`${base}/api/apps`, { headers: { cookie } });
  if (!res.ok) throw new Error(`listApps failed: ${res.status}`);
  return (await res.json()) as AppSummary[];
}

async function startRun(
  base: string,
  cookie: string,
  appId: string,
  action: string,
  inputs: Record<string, unknown>,
): Promise<{ status: number; body: RunRow | { error?: string } }> {
  const res = await fetch(`${base}/api/apps/${appId}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ action, inputs }),
  });
  const body = (await res.json()) as RunRow | { error?: string };
  return { status: res.status, body };
}

async function pollRun(
  base: string,
  cookie: string,
  appId: string,
  runId: string,
  timeoutMs: number,
): Promise<{ finalStatus: 'success' | 'error' | 'timeout' | 'polling-timeout'; row: RunRow }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${base}/api/apps/${appId}/runs/${runId}`, {
      headers: { cookie },
    });
    if (!res.ok) throw new Error(`pollRun failed: ${res.status}`);
    const row = (await res.json()) as RunRow;
    if (row.status === 'success' || row.status === 'error' || row.status === 'timeout') {
      return { finalStatus: row.status, row };
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  // Polling timed out on our end; fetch one more snapshot for the report
  const res = await fetch(`${base}/api/apps/${appId}/runs/${runId}`, {
    headers: { cookie },
  });
  const row = (await res.json()) as RunRow;
  return { finalStatus: 'polling-timeout', row };
}

// ---------- classification ----------
function classify(
  httpStatus: number,
  row: RunRow,
  finalStatus: string,
  skipReason: string | null,
): { cls: Classification; note: string | null; size: number; preview: string } {
  if (skipReason) {
    return { cls: 'skipped', note: skipReason, size: 0, preview: '' };
  }
  if (httpStatus >= 400) {
    return {
      cls: 'fail',
      note: `HTTP ${httpStatus}`,
      size: 0,
      preview: '',
    };
  }
  const outputsObj = row.outputs ?? {};
  const outputJson = JSON.stringify(outputsObj);
  const size = outputJson.length;
  // Preview: strip JSON braces/quotes so the first 200 chars are readable
  const flat = Object.values(outputsObj)
    .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
    .join(' | ');
  const preview = flat.slice(0, 200);

  if (finalStatus === 'polling-timeout') {
    return { cls: 'slow', note: 'run still running after audit timeout', size, preview };
  }
  if (row.status === 'timeout') {
    return { cls: 'timeout', note: row.error || 'run timed out', size, preview };
  }
  if (row.status === 'error') {
    return { cls: 'fail', note: row.error || 'run errored', size, preview };
  }
  // status === success
  // Silent failure: 200 OK, marked success, but the output is empty or trivial.
  if (!row.outputs || Object.keys(row.outputs).length === 0) {
    return { cls: 'silent-failure', note: 'no outputs produced', size, preview };
  }
  if (size < 20) {
    return {
      cls: 'silent-failure',
      note: `output too small (${size} bytes)`,
      size,
      preview,
    };
  }
  return { cls: 'pass', note: null, size, preview };
}

// ---------- main ----------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`# Floom audit-runs`);
  console.log(`# base: ${args.base}`);
  console.log(`# timeout: ${args.timeoutMs}ms per app`);
  console.log();

  const cookie = await login(args.base, args.password);
  let apps = await listApps(args.base, cookie);
  if (args.onlyPublished) {
    apps = apps.filter((a) => a.public_access === 1 && !!a.published_slug);
  }
  console.log(`# found ${apps.length} apps\n`);

  const reports: Report[] = [];

  for (const app of apps) {
    const actionNames = Object.keys(app.manifest.actions);
    if (actionNames.length === 0) {
      reports.push({
        app_id: app.id,
        app_name: app.name,
        action: '(none)',
        classification: 'skipped',
        http_status: 0,
        status: 'no-actions',
        duration_ms: null,
        output_size: 0,
        output_preview: '',
        error: null,
        note: 'manifest has no actions',
      });
      continue;
    }
    if (app.status !== 'active') {
      reports.push({
        app_id: app.id,
        app_name: app.name,
        action: actionNames[0],
        classification: 'skipped',
        http_status: 0,
        status: app.status,
        duration_ms: null,
        output_size: 0,
        output_preview: '',
        error: null,
        note: `app is ${app.status}, not active`,
      });
      continue;
    }
    // Pick the first action (prefer "run" if it exists)
    const actionName = actionNames.includes('run') ? 'run' : actionNames[0];
    const action = app.manifest.actions[actionName];
    const { inputs, skipReason } = buildInputs(action);

    process.stdout.write(`running ${app.name} :: ${actionName}... `);
    if (skipReason) {
      console.log(`SKIP (${skipReason})`);
      reports.push({
        app_id: app.id,
        app_name: app.name,
        action: actionName,
        classification: 'skipped',
        http_status: 0,
        status: 'skipped',
        duration_ms: null,
        output_size: 0,
        output_preview: '',
        error: null,
        note: skipReason,
      });
      continue;
    }

    try {
      const started = Date.now();
      const { status: httpStatus, body } = await startRun(
        args.base,
        cookie,
        app.id,
        actionName,
        inputs,
      );
      if (httpStatus >= 400 || !('id' in body)) {
        const err = (body as { error?: string }).error || 'unknown';
        console.log(`FAIL (HTTP ${httpStatus}: ${err})`);
        reports.push({
          app_id: app.id,
          app_name: app.name,
          action: actionName,
          classification: 'fail',
          http_status: httpStatus,
          status: 'dispatch-failed',
          duration_ms: Date.now() - started,
          output_size: 0,
          output_preview: '',
          error: err,
          note: 'dispatch rejected',
        });
        continue;
      }
      const runId = (body as RunRow).id;
      const { finalStatus, row } = await pollRun(
        args.base,
        cookie,
        app.id,
        runId,
        args.timeoutMs,
      );
      const cls = classify(httpStatus, row, finalStatus, null);
      const duration = row.duration_ms ?? Date.now() - started;
      console.log(
        `${cls.cls.toUpperCase()} (${duration}ms, ${cls.size}B)${cls.note ? ' - ' + cls.note : ''}`,
      );
      reports.push({
        app_id: app.id,
        app_name: app.name,
        action: actionName,
        classification: cls.cls,
        http_status: httpStatus,
        status: row.status,
        duration_ms: duration,
        output_size: cls.size,
        output_preview: cls.preview,
        error: row.error,
        note: cls.note,
      });
    } catch (e) {
      const msg = (e as Error).message;
      console.log(`ERROR (${msg})`);
      reports.push({
        app_id: app.id,
        app_name: app.name,
        action: actionName,
        classification: 'fail',
        http_status: 0,
        status: 'exception',
        duration_ms: null,
        output_size: 0,
        output_preview: '',
        error: msg,
        note: 'exception during run',
      });
    }
  }

  // ---------- report ----------
  const counts: Record<Classification, number> = {
    pass: 0,
    fail: 0,
    slow: 0,
    'silent-failure': 0,
    timeout: 0,
    skipped: 0,
  };
  for (const r of reports) counts[r.classification]++;

  const lines: string[] = [];
  lines.push('='.repeat(78));
  lines.push('Floom audit-runs report');
  lines.push(`base: ${args.base}`);
  lines.push(`timestamp: ${new Date().toISOString()}`);
  lines.push(`total apps: ${reports.length}`);
  lines.push(
    `pass: ${counts.pass}  fail: ${counts.fail}  silent-failure: ${counts['silent-failure']}  slow: ${counts.slow}  timeout: ${counts.timeout}  skipped: ${counts.skipped}`,
  );
  lines.push('='.repeat(78));
  lines.push('');

  for (const r of reports) {
    lines.push(`[${r.classification.toUpperCase()}] ${r.app_name} (${r.app_id})`);
    lines.push(`  action: ${r.action}`);
    lines.push(`  status: ${r.status}  http: ${r.http_status}`);
    if (r.duration_ms !== null) lines.push(`  duration: ${r.duration_ms}ms`);
    lines.push(`  output_size: ${r.output_size}B`);
    if (r.output_preview)
      lines.push(`  preview: ${r.output_preview.replace(/\s+/g, ' ')}`);
    if (r.error) lines.push(`  error: ${r.error}`);
    if (r.note) lines.push(`  note: ${r.note}`);
    lines.push('');
  }

  const reportText = lines.join('\n');
  console.log();
  console.log(reportText);
  if (args.out) {
    writeFileSync(args.out, reportText, 'utf-8');
    console.log(`# wrote report to ${args.out}`);
  }

  // Exit non-zero if any silent failures
  if (counts['silent-failure'] > 0 || counts.fail > 0) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('fatal:', e);
  process.exit(2);
});
