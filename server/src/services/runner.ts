import { db } from '../db.js';
import { runAppContainer } from './docker.js';
import { getOrCreateStream, finishStream } from '../lib/log-stream.js';
import { matchKnowledgeDocs, type KnowledgeDoc } from '../lib/knowledge-matcher.js';
import { notify } from './notifier.js';
import type { AppRecord, AppVersionRecord, DocumentRecord, Environment, ErrorType, NormalizedManifest, OAuthConnectionRecord, OAuthProviderRecord, RunRecord, RunStatus } from '../types.js';

interface UpdateRunArgs {
  status?: RunStatus;
  outputs?: unknown;
  error?: string | null;
  error_type?: ErrorType | null;
  logs?: string;
  duration_ms?: number | null;
  finished?: boolean;
}

export function updateRun(runId: string, patch: UpdateRunArgs): void {
  const cols: string[] = [];
  const values: unknown[] = [];
  if (patch.status !== undefined) {
    cols.push('status = ?');
    values.push(patch.status);
  }
  if (patch.outputs !== undefined) {
    cols.push('outputs = ?');
    values.push(JSON.stringify(patch.outputs));
  }
  if (patch.error !== undefined) {
    cols.push('error = ?');
    values.push(patch.error);
  }
  if (patch.error_type !== undefined) {
    cols.push('error_type = ?');
    values.push(patch.error_type);
  }
  if (patch.logs !== undefined) {
    cols.push('logs = ?');
    values.push(patch.logs);
  }
  if (patch.duration_ms !== undefined) {
    cols.push('duration_ms = ?');
    values.push(patch.duration_ms);
  }
  if (patch.finished) {
    cols.push("finished_at = datetime('now')");
  }
  if (cols.length === 0) return;
  values.push(runId);
  db.prepare(`UPDATE runs SET ${cols.join(', ')} WHERE id = ?`).run(...values);
}

interface EntrypointResult {
  ok: boolean;
  outputs?: unknown;
  error?: string;
  error_type?: ErrorType;
  logs?: string;
}

/**
 * Parse the entrypoint's single-line JSON result from container stdout.
 * The entrypoint prefixes the result with __FLOOM_RESULT__ so we can
 * distinguish it from user print() statements. If no marker is found, we
 * try to parse the last non-empty line as JSON.
 */
function parseEntrypointOutput(stdout: string): EntrypointResult | null {
  const marker = '__FLOOM_RESULT__';
  const idx = stdout.lastIndexOf(marker);
  if (idx !== -1) {
    const jsonPart = stdout.slice(idx + marker.length);
    const nl = jsonPart.indexOf('\n');
    const line = nl === -1 ? jsonPart : jsonPart.slice(0, nl);
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }
  // Fallback: try parsing the last non-empty line.
  const lines = stdout.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Extract user logs from stdout (everything before the marker line).
 */
function extractUserLogs(stdout: string): string {
  const marker = '__FLOOM_RESULT__';
  const idx = stdout.lastIndexOf(marker);
  if (idx === -1) return stdout;
  return stdout.slice(0, idx);
}

/**
 * Resolve the Docker image to use for a given environment.
 * - 'staging' -> look up the app's staging_version in app_versions
 * - 'production' -> look up the app's current_version in app_versions, fallback to app.docker_image
 */
function resolveImage(app: AppRecord, environment: Environment): string | undefined {
  const targetVersion = environment === 'staging' ? app.staging_version : app.current_version;
  if (targetVersion) {
    const versionRow = db.prepare(
      'SELECT docker_image FROM app_versions WHERE app_id = ? AND version = ?',
    ).get(app.id, targetVersion) as { docker_image: string } | undefined;
    if (versionRow) return versionRow.docker_image;
  }
  // Fallback for production: use the app's docker_image field directly.
  return app.docker_image ?? undefined;
}

/**
 * Runs an action asynchronously. Updates the run record as it progresses.
 * Returns immediately; the actual container work happens in the background.
 */
export function dispatchRun(
  app: AppRecord,
  manifest: NormalizedManifest,
  runId: string,
  action: string,
  inputs: Record<string, unknown>,
  environment: Environment = 'production',
): void {
  // Load secrets fresh at dispatch time.
  // 1. Global secrets (app_id IS NULL)
  const globalRows = db.prepare('SELECT name, value FROM secrets WHERE app_id IS NULL').all() as {
    name: string;
    value: string;
  }[];
  // 2. Per-app secrets (app_id = this app)
  const appRows = db.prepare('SELECT name, value FROM secrets WHERE app_id = ?').all(app.id) as {
    name: string;
    value: string;
  }[];
  // Merge: start with globals, per-app overrides same name.
  const mergedSecrets: Record<string, string> = {};
  for (const row of globalRows) mergedSecrets[row.name] = row.value;
  for (const row of appRows) mergedSecrets[row.name] = row.value;
  // Only inject secrets the manifest asks for.
  const secrets: Record<string, string> = {};
  for (const name of manifest.secrets_needed || []) {
    if (mergedSecrets[name]) secrets[name] = mergedSecrets[name];
  }

  // Inject OAuth tokens from workspace connections as env vars.
  // E.g., google -> GOOGLE_ACCESS_TOKEN, slack -> SLACK_ACCESS_TOKEN.
  if (app.workspace_id) {
    const oauthConns = db
      .prepare(
        `SELECT c.access_token, c.expires_at, p.slug
         FROM oauth_connections c
         JOIN oauth_providers p ON p.id = c.provider_id
         WHERE c.workspace_id = ?`,
      )
      .all(app.workspace_id) as { access_token: string; expires_at: string | null; slug: string }[];

    for (const conn of oauthConns) {
      // Skip expired tokens.
      if (conn.expires_at && new Date(conn.expires_at) <= new Date()) continue;
      const envName = `${conn.slug.toUpperCase()}_ACCESS_TOKEN`;
      // Don't override an explicit secret with the same name.
      if (!secrets[envName]) {
        secrets[envName] = conn.access_token;
      }
    }
  }

  // Inject workspace knowledge if the manifest opts in.
  // Smart context infusion: match docs against input keywords instead of
  // injecting all documents blindly.
  // Folder-level scoping: if the app belongs to a folder, load both
  // workspace-level docs (folder_id IS NULL) and folder-scoped docs.
  // Folder docs take priority on name collisions.
  if (manifest.knowledge_enabled && app.workspace_id) {
    // 1. Always load workspace-level docs (folder_id IS NULL)
    const workspaceDocs = db
      .prepare('SELECT name, raw_text FROM documents WHERE workspace_id = ? AND folder_id IS NULL')
      .all(app.workspace_id) as KnowledgeDoc[];

    // 2. If the app has a folder_id, also load folder-scoped docs
    let folderDocs: KnowledgeDoc[] = [];
    if (app.folder_id) {
      folderDocs = db
        .prepare('SELECT name, raw_text FROM documents WHERE workspace_id = ? AND folder_id = ?')
        .all(app.workspace_id, app.folder_id) as KnowledgeDoc[];
    }

    // 3. Merge: folder docs override workspace docs on name collision
    const docMap = new Map<string, KnowledgeDoc>();
    for (const doc of workspaceDocs) docMap.set(doc.name, doc);
    for (const doc of folderDocs) docMap.set(doc.name, doc); // override
    const allDocs = Array.from(docMap.values());

    if (allDocs.length > 0) {
      const actionSpec = manifest.actions[action];
      const { matched, keywords } = matchKnowledgeDocs(
        allDocs,
        inputs,
        actionSpec?.inputs ?? [],
      );
      if (keywords.size > 0) {
        const matchedNames = matched.map((d) => d.name).join(', ');
        console.log(
          `[runner] injecting ${matched.length}/${allDocs.length} knowledge docs (matched: ${matchedNames})`,
        );
      }
      if (folderDocs.length > 0) {
        console.log(
          `[runner] knowledge sources: ${workspaceDocs.length} workspace + ${folderDocs.length} folder docs`,
        );
      }
      const knowledge: Record<string, string> = {};
      for (const doc of matched) {
        knowledge[doc.name] = doc.raw_text;
      }
      inputs._knowledge = knowledge;
    }
  }

  // Resolve the Docker image for the requested environment.
  const image = resolveImage(app, environment);

  updateRun(runId, { status: 'running' });

  // Fire-and-forget. The function below catches everything.
  void runActionWorker({
    appId: app.id,
    runId,
    action,
    inputs,
    secrets,
    image,
  });
}

async function runActionWorker(opts: {
  appId: string;
  runId: string;
  action: string;
  inputs: Record<string, unknown>;
  secrets: Record<string, string>;
  image?: string;
}): Promise<void> {
  const logStream = getOrCreateStream(opts.runId);

  try {
    const result = await runAppContainer({
      appId: opts.appId,
      runId: opts.runId,
      action: opts.action,
      inputs: opts.inputs,
      secrets: opts.secrets,
      image: opts.image,
      onOutput: (chunk, stream) => {
        // Split into lines so each SSE event is one line
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line) logStream.append(line, stream);
        }
      },
    });

    const parsed = parseEntrypointOutput(result.stdout);
    const userLogs = extractUserLogs(result.stdout) + (result.stderr ? '\n' + result.stderr : '');

    if (result.timedOut) {
      updateRun(opts.runId, {
        status: 'timeout',
        error: `Run timed out`,
        error_type: 'timeout',
        logs: userLogs,
        duration_ms: result.durationMs,
        finished: true,
      });
      return;
    }

    if (result.oomKilled) {
      updateRun(opts.runId, {
        status: 'error',
        error: 'Container ran out of memory. Increase RUNNER_MEMORY.',
        error_type: 'oom',
        logs: userLogs,
        duration_ms: result.durationMs,
        finished: true,
      });
      return;
    }

    if (parsed && parsed.ok === true) {
      updateRun(opts.runId, {
        status: 'success',
        outputs: parsed.outputs ?? null,
        logs: userLogs,
        duration_ms: result.durationMs,
        finished: true,
      });
      return;
    }

    if (parsed && parsed.ok === false) {
      updateRun(opts.runId, {
        status: 'error',
        error: parsed.error || 'Unknown error',
        error_type: parsed.error_type || 'runtime_error',
        logs: (parsed.logs ? parsed.logs + '\n' : '') + userLogs,
        duration_ms: result.durationMs,
        finished: true,
      });
      return;
    }

    // No parseable result. Surface exit code + raw output.
    updateRun(opts.runId, {
      status: 'error',
      error:
        result.exitCode === 0
          ? 'Container exited cleanly but emitted no result'
          : `Container exited with code ${result.exitCode}`,
      error_type: 'runtime_error',
      logs: result.stdout + '\n' + result.stderr,
      duration_ms: result.durationMs,
      finished: true,
    });
  } catch (err) {
    const e = err as Error;
    updateRun(opts.runId, {
      status: 'error',
      error: e.message || 'Runner crashed',
      error_type: 'runtime_error',
      logs: e.stack || '',
      finished: true,
    });
  } finally {
    finishStream(opts.runId);

    // Fire webhook notifications based on final run status.
    try {
      const finishedRun = db.prepare('SELECT * FROM runs WHERE id = ?').get(opts.runId) as RunRecord | undefined;
      const appRow = db.prepare('SELECT name, workspace_id FROM apps WHERE id = ?').get(opts.appId) as { name: string; workspace_id: string | null } | undefined;
      if (finishedRun && appRow?.workspace_id) {
        const wsId = appRow.workspace_id;
        const appName = appRow.name;

        // run_failure: any error or timeout
        if (finishedRun.status === 'error' || finishedRun.status === 'timeout') {
          notify(wsId, 'run_failure', {
            app_name: appName,
            action: finishedRun.action,
            error: finishedRun.error,
            error_type: finishedRun.error_type,
            run_id: finishedRun.id,
          });
        }

        // schedule_complete: any scheduled run that finishes
        if (finishedRun.triggered_by === 'schedule') {
          notify(wsId, 'schedule_complete', {
            app_name: appName,
            action: finishedRun.action,
            status: finishedRun.status,
            duration_ms: finishedRun.duration_ms,
            run_id: finishedRun.id,
          });
        }
      }
    } catch {
      // Notification errors must never crash the runner.
    }
  }
}

export function getRun(runId: string): RunRecord | undefined {
  return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRecord | undefined;
}
