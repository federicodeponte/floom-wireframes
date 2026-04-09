/**
 * MCP (Model Context Protocol) endpoint for Floom Docker.
 *
 * Exposes 5 tools: floom_list, floom_get, floom_run, floom_deploy, floom_update.
 * Uses the WebStandardStreamableHTTPServerTransport so it works natively with Hono.
 *
 * TODO: Add auth (Bearer token or MCP transport auth). Currently open -- runs
 * on localhost behind nginx basic auth.
 *
 * === Client configuration ===
 *
 * Claude Desktop (claude_desktop_config.json):
 *   { "mcpServers": { "floom": { "url": "http://localhost:3000/mcp" } } }
 *
 * Claude Code (.claude/settings.json):
 *   { "mcpServers": { "floom": { "url": "http://localhost:3000/mcp" } } }
 */
import { Hono } from 'hono';
import { z } from 'zod/v4';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { db, APPS_DIR } from '../db.js';
import { newAppId, newRunId } from '../lib/ids.js';
import { normalizeManifest, ManifestError, validateInputs } from '../services/manifest.js';
import { buildAppImage, removeAppImage } from '../services/docker.js';
import { dispatchRun, getRun } from '../services/runner.js';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_WORKSPACE_ID } from '../db.js';
import type { AppRecord, NormalizedManifest, RunRecord } from '../types.js';

export const mcpRouter = new Hono();

/**
 * Resolve a workspace ID from a slug or query param. MCP clients typically
 * can't set cookies, so workspace is passed via ?workspace=<slug>.
 */
function resolveWorkspaceFromSlugOrQuery(slugOrId: string | undefined): string {
  if (!slugOrId) return DEFAULT_WORKSPACE_ID;
  // Try by slug first, then by id.
  const bySlug = db.prepare('SELECT id FROM workspaces WHERE slug = ?').get(slugOrId) as { id: string } | undefined;
  if (bySlug) return bySlug.id;
  const byId = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(slugOrId) as { id: string } | undefined;
  if (byId) return byId.id;
  return DEFAULT_WORKSPACE_ID;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatApp(row: AppRecord) {
  const manifest = JSON.parse(row.manifest) as NormalizedManifest;
  const actions: Record<string, { label: string; description?: string }> = {};
  for (const [name, spec] of Object.entries(manifest.actions)) {
    actions[name] = { label: spec.label, description: spec.description };
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    actions,
    created_at: row.created_at,
  };
}

function formatRun(row: RunRecord) {
  return {
    id: row.id,
    app_id: row.app_id,
    action: row.action,
    inputs: row.inputs ? JSON.parse(row.inputs) : null,
    outputs: row.outputs ? JSON.parse(row.outputs) : null,
    logs: row.logs,
    status: row.status,
    error: row.error,
    error_type: row.error_type,
    duration_ms: row.duration_ms,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

/** Poll a run until it reaches a terminal state. Max 10 minutes. */
async function waitForRun(runId: string): Promise<RunRecord> {
  const MAX_WAIT_MS = 10 * 60 * 1000;
  const POLL_INTERVAL_MS = 2000;
  const deadline = Date.now() + MAX_WAIT_MS;

  while (Date.now() < deadline) {
    const row = getRun(runId);
    if (!row) throw new Error(`Run ${runId} not found`);
    if (['success', 'error', 'timeout'].includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  // Timed out waiting -- return whatever state we have.
  const row = getRun(runId);
  if (!row) throw new Error(`Run ${runId} not found`);
  return row;
}

// ---------------------------------------------------------------------------
// MCP server factory (stateless: one per request)
// ---------------------------------------------------------------------------

function createMcpServer(workspaceId: string): McpServer {
  const server = new McpServer({
    name: 'floom-docker',
    version: '0.0.1',
  });

  // -- floom_list --------------------------------------------------------
  server.registerTool('floom_list', {
    title: 'List Apps',
    description: 'List all deployed apps with their actions, status, and run counts',
  }, async () => {
    const rows = db
      .prepare('SELECT * FROM apps WHERE workspace_id = ? ORDER BY updated_at DESC')
      .all(workspaceId) as AppRecord[];
    const apps = rows.map((row) => {
      const app = formatApp(row);
      const { count } = db
        .prepare('SELECT COUNT(*) as count FROM runs WHERE app_id = ?')
        .get(row.id) as { count: number };
      return { ...app, run_count: count };
    });
    return { content: [{ type: 'text', text: JSON.stringify(apps, null, 2) }] };
  });

  // -- floom_get ----------------------------------------------------------
  server.registerTool('floom_get', {
    title: 'Get App',
    description: 'Get app details including manifest and latest run result',
    inputSchema: {
      appId: z.string().describe('App ID'),
    },
  }, async ({ appId }) => {
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as
      | AppRecord
      | undefined;
    if (!row) {
      return {
        isError: true,
        content: [{ type: 'text', text: `App not found: ${appId}` }],
      };
    }

    const manifest = JSON.parse(row.manifest) as NormalizedManifest;
    const latestRun = db
      .prepare('SELECT * FROM runs WHERE app_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(appId) as RunRecord | undefined;

    const result: Record<string, unknown> = {
      id: row.id,
      name: row.name,
      description: row.description,
      status: row.status,
      manifest,
      docker_image: row.docker_image,
      created_at: row.created_at,
      updated_at: row.updated_at,
      latest_run: latestRun ? formatRun(latestRun) : null,
    };

    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  });

  // -- floom_run ----------------------------------------------------------
  server.registerTool('floom_run', {
    title: 'Run App',
    description:
      'Run an app action and wait for the result. Returns outputs when complete.',
    inputSchema: {
      appId: z.string().describe('App ID'),
      action: z
        .string()
        .optional()
        .describe(
          "Action name (e.g. 'generate', 'refresh'). Defaults to 'run' for single-action apps.",
        ),
      inputs: z.record(z.string(), z.unknown()).describe('Input values matching the action input schema'),
    },
  }, async ({ appId, action, inputs }) => {
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as
      | AppRecord
      | undefined;
    if (!row) {
      return {
        isError: true,
        content: [{ type: 'text', text: `App not found: ${appId}` }],
      };
    }
    if (row.status !== 'active') {
      return {
        isError: true,
        content: [{ type: 'text', text: `App is ${row.status}, cannot run` }],
      };
    }

    const manifest = JSON.parse(row.manifest) as NormalizedManifest;
    const actionNames = Object.keys(manifest.actions);

    // Resolve action name (same logic as apps.ts)
    let actionName = action;
    if (!actionName) {
      if (manifest.actions.run) actionName = 'run';
      else if (actionNames.length === 1) actionName = actionNames[0];
      else {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Missing "action". Available: ${actionNames.join(', ')}`,
            },
          ],
        };
      }
    }

    const actionSpec = manifest.actions[actionName];
    if (!actionSpec) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Action "${actionName}" not found. Available: ${actionNames.join(', ')}`,
          },
        ],
      };
    }

    let validatedInputs: Record<string, unknown>;
    try {
      validatedInputs = validateInputs(actionSpec, inputs ?? {});
    } catch (err) {
      const e = err as ManifestError;
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid inputs: ${e.message}` }],
      };
    }

    const runId = newRunId();
    db.prepare(
      `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by) VALUES (?, ?, ?, ?, 'pending', 'mcp')`,
    ).run(runId, appId, actionName, JSON.stringify(validatedInputs));

    dispatchRun(row, manifest, runId, actionName, validatedInputs);

    const finishedRun = await waitForRun(runId);

    if (['success', 'error', 'timeout'].includes(finishedRun.status)) {
      const formatted = formatRun(finishedRun);
      return {
        isError: finishedRun.status !== 'success',
        content: [{ type: 'text', text: JSON.stringify(formatted, null, 2) }],
      };
    }

    // Still running after 10 min -- return partial info.
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              run_id: runId,
              status: finishedRun.status,
              message: 'Run still in progress after 10 minutes. Poll manually.',
            },
            null,
            2,
          ),
        },
      ],
    };
  });

  // -- floom_deploy -------------------------------------------------------
  server.registerTool('floom_deploy', {
    title: 'Deploy App',
    description: 'Deploy a new Python app. Provide the source code and manifest.',
    inputSchema: {
      code: z.string().describe('Python source code (single file)'),
      manifest: z
        .record(z.string(), z.unknown())
        .describe(
          'App manifest (name, description, actions, python_dependencies, secrets_needed)',
        ),
    },
  }, async ({ code, manifest: manifestRaw }) => {
    const id = newAppId();
    const codeDir = join(APPS_DIR, id);
    mkdirSync(codeDir, { recursive: true });

    writeFileSync(join(codeDir, 'app.py'), code);

    let manifest: NormalizedManifest;
    try {
      manifest = normalizeManifest(manifestRaw);
    } catch (err) {
      rmSync(codeDir, { recursive: true, force: true });
      const e = err as ManifestError;
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid manifest: ${e.message} (field: ${e.field})` }],
      };
    }

    db.prepare(
      `INSERT INTO apps (id, name, description, manifest, status, code_path, workspace_id)
       VALUES (?, ?, ?, ?, 'deploying', ?, ?)`,
    ).run(id, manifest.name, manifest.description, JSON.stringify(manifest), codeDir, workspaceId);

    try {
      const { tag } = await buildAppImage(id, codeDir, manifest);
      db.prepare(
        `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(tag, id);
    } catch (err) {
      const e = err as Error;
      db.prepare(
        `UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`,
      ).run(id);
      return {
        isError: true,
        content: [
          { type: 'text', text: `Docker build failed: ${e.message}\nApp ID: ${id}` },
        ],
      };
    }

    const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(formatApp(appRow), null, 2),
        },
      ],
    };
  });

  // -- floom_update -------------------------------------------------------
  server.registerTool('floom_update', {
    title: 'Update App',
    description: 'Deploy a new version of an existing app.',
    inputSchema: {
      appId: z.string().describe('App ID'),
      code: z.string().describe('Python source code (single file)'),
      manifest: z
        .record(z.string(), z.unknown())
        .describe(
          'App manifest (name, description, actions, python_dependencies, secrets_needed)',
        ),
    },
  }, async ({ appId, code, manifest: manifestRaw }) => {
    const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as
      | AppRecord
      | undefined;
    if (!existing) {
      return {
        isError: true,
        content: [{ type: 'text', text: `App not found: ${appId}` }],
      };
    }

    const codeDir = existing.code_path;
    rmSync(codeDir, { recursive: true, force: true });
    mkdirSync(codeDir, { recursive: true });

    writeFileSync(join(codeDir, 'app.py'), code);

    let manifest: NormalizedManifest;
    try {
      manifest = normalizeManifest(manifestRaw);
    } catch (err) {
      const e = err as ManifestError;
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid manifest: ${e.message} (field: ${e.field})` }],
      };
    }

    db.prepare(
      `UPDATE apps SET name = ?, description = ?, manifest = ?, status = 'deploying', updated_at = datetime('now') WHERE id = ?`,
    ).run(manifest.name, manifest.description, JSON.stringify(manifest), appId);

    try {
      await removeAppImage(appId);
      const { tag } = await buildAppImage(appId, codeDir, manifest);
      db.prepare(
        `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(tag, appId);
    } catch (err) {
      db.prepare(
        `UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`,
      ).run(appId);
      const e = err as Error;
      return {
        isError: true,
        content: [{ type: 'text', text: `Docker build failed: ${e.message}` }],
      };
    }

    const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId) as AppRecord;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(formatApp(appRow), null, 2),
        },
      ],
    };
  });

  return server;
}

// ---------------------------------------------------------------------------
// Hono route: all methods on /mcp
// ---------------------------------------------------------------------------

mcpRouter.all('/', async (c) => {
  const wsParam = new URL(c.req.url).searchParams.get('workspace') ?? undefined;
  const wsId = resolveWorkspaceFromSlugOrQuery(wsParam);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  const server = createMcpServer(wsId);
  await server.connect(transport);
  const response = await transport.handleRequest(c.req.raw);
  return response;
});

// Workspace-scoped MCP endpoint: /mcp/:workspaceSlug
mcpRouter.all('/:workspaceSlug', async (c) => {
  const slug = c.req.param('workspaceSlug');
  const wsId = resolveWorkspaceFromSlugOrQuery(slug);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  const server = createMcpServer(wsId);
  await server.connect(transport);
  const response = await transport.handleRequest(c.req.raw);
  return response;
});
