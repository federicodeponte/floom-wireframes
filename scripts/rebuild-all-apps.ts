#!/usr/bin/env npx tsx
/**
 * rebuild-all-apps.ts -- one-shot rebuild for every active app whose
 * Docker image has gone missing.
 *
 * Calls POST /api/monitoring/heal-images on a running floom-docker
 * instance, which invokes healMissingAppImages() inside the server
 * process. This is how today's 32 broken apps (after the 2026-04-10
 * `docker image prune -a` incident) get fixed without a server restart.
 *
 * Usage:
 *   npx tsx scripts/rebuild-all-apps.ts \
 *     --base http://localhost:3150 \
 *     --password $AUTH_PASSWORD
 *
 * Env fallbacks: FLOOM_BASE_URL, AUTH_PASSWORD.
 *
 * Note: the /api/monitoring/heal-images endpoint is auth-gated, so
 * this script logs in first (same shape as scripts/audit-runs.ts).
 */

type Args = {
  base: string;
  password: string;
  timeoutMs: number;
};

type HealDetail = {
  appId: string;
  name: string;
  image: string | null;
  outcome: 'present' | 'healed' | 'failed' | 'skipped';
  reason: string;
  durationMs: number;
};

type HealResponse = {
  checked: number;
  missing: number;
  healed: number;
  failed: number;
  skipped: number;
  duration_ms: number;
  details: HealDetail[];
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: process.env.FLOOM_BASE_URL || 'http://localhost:3150',
    password: process.env.AUTH_PASSWORD || process.env.FLOOM_PASSWORD || '',
    // Heal can take a long time on first run (one build per app). Default
    // to 30 minutes; the server itself caps each build at BUILD_TIMEOUT.
    timeoutMs: 30 * 60 * 1000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') args.base = argv[++i];
    else if (a === '--password') args.password = argv[++i];
    else if (a === '--timeout') args.timeoutMs = Number(argv[++i]);
  }
  if (!args.password) {
    console.error('error: --password or AUTH_PASSWORD env var required');
    process.exit(2);
  }
  return args;
}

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
  return setCookie.split(';')[0];
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  console.log('='.repeat(72));
  console.log('rebuild-all-apps -- heal every missing Docker image');
  console.log(`base:    ${args.base}`);
  console.log(`started: ${new Date().toISOString()}`);
  console.log('='.repeat(72));
  console.log();

  const cookie = await login(args.base, args.password);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${args.base}/api/monitoring/heal-images`, {
      method: 'POST',
      headers: { cookie },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const text = await res.text();
    console.error(`heal-images request failed: HTTP ${res.status}`);
    console.error(text);
    process.exit(1);
  }

  const summary = (await res.json()) as HealResponse;

  console.log();
  console.log('='.repeat(72));
  console.log('Summary');
  console.log('='.repeat(72));
  console.log(`checked:  ${summary.checked}`);
  console.log(`missing:  ${summary.missing}`);
  console.log(`healed:   ${summary.healed}`);
  console.log(`failed:   ${summary.failed}`);
  console.log(`skipped:  ${summary.skipped}`);
  console.log(`duration: ${formatMs(summary.duration_ms)}`);
  console.log();

  if (summary.details.length === 0) {
    console.log('(no details returned)');
    return;
  }

  const changed = summary.details.filter((d) => d.outcome !== 'present');
  const present = summary.details.filter((d) => d.outcome === 'present');

  if (changed.length > 0) {
    const width = Math.min(30, Math.max(...changed.map((d) => d.name.length)));
    console.log('Per-app results');
    console.log('-'.repeat(72));
    for (const d of changed) {
      const tag = d.outcome.toUpperCase().padEnd(8);
      const name = d.name.padEnd(width);
      const duration = formatMs(d.durationMs).padStart(8);
      console.log(`${tag} ${name} ${duration}  ${d.reason}`);
    }
  }

  if (present.length > 0) {
    console.log();
    console.log(`(${present.length} app(s) already had their images present; not listed)`);
  }

  if (summary.failed > 0) {
    console.error();
    console.error(`FAILURE: ${summary.failed} app(s) could not be healed.`);
    process.exit(1);
  }
  console.log();
  console.log('OK: all missing images were healed (or none were missing).');
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(2);
});
