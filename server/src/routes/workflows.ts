import { Hono } from 'hono';
import { db } from '../db.js';
import { newWorkflowId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import {
  getWorkflow,
  getWorkflowRun,
  resumeWorkflowRun,
  startWorkflowRun,
} from '../services/workflow-runtime.js';
import type { WorkflowRecord, WorkflowRunRecord, WorkflowStep } from '../types.js';

export const workflowsRouter = new Hono();
export const workflowRunsRouter = new Hono();

function rowToWorkflow(row: WorkflowRecord): Record<string, unknown> {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    description: row.description,
    steps: JSON.parse(row.steps) as WorkflowStep[],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToRun(row: WorkflowRunRecord): Record<string, unknown> {
  return {
    id: row.id,
    workflow_id: row.workflow_id,
    status: row.status,
    current_step: row.current_step,
    state: JSON.parse(row.state) as Record<string, unknown>,
    pause_reason: row.pause_reason,
    error: row.error,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

function validateSteps(raw: unknown): WorkflowStep[] {
  if (!Array.isArray(raw)) throw new Error('steps must be an array');
  const out: WorkflowStep[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] as Record<string, unknown>;
    if (!s || typeof s !== 'object') {
      throw new Error(`step[${i}] must be an object`);
    }
    if (typeof s.id !== 'string' || !s.id) {
      throw new Error(`step[${i}] needs a non-empty string "id"`);
    }
    if (seenIds.has(s.id)) {
      throw new Error(`step[${i}] has duplicate id "${s.id}"`);
    }
    seenIds.add(s.id);
    if (typeof s.name !== 'string' || !s.name) {
      throw new Error(`step[${i}] needs a non-empty string "name"`);
    }
    if (typeof s.type !== 'string') {
      throw new Error(`step[${i}] needs a "type"`);
    }
    if (s.type === 'app-call') {
      if (!s.app_id && !s.app_slug_or_hint) {
        throw new Error(`step[${i}] (app-call) needs "app_id" or "app_slug_or_hint"`);
      }
    } else if (s.type === 'http') {
      if (typeof s.url !== 'string') throw new Error(`step[${i}] (http) needs "url"`);
    } else if (s.type === 'transform') {
      if (typeof s.expression !== 'string') {
        throw new Error(`step[${i}] (transform) needs "expression"`);
      }
    } else if (s.type === 'human-approval') {
      // no required fields beyond id/name
    } else {
      throw new Error(`step[${i}] has unknown type "${String(s.type)}"`);
    }
    out.push(s as unknown as WorkflowStep);
  }
  return out;
}

// ---------- /api/workflows ----------

// GET list
workflowsRouter.get('/', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const rows = db
    .prepare('SELECT * FROM workflows WHERE workspace_id = ? ORDER BY updated_at DESC')
    .all(workspaceId) as WorkflowRecord[];
  return c.json(rows.map(rowToWorkflow));
});

// POST create
workflowsRouter.post('/', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    description?: string;
    steps?: unknown;
  };
  if (!body.name || typeof body.name !== 'string') {
    return c.json({ error: 'name is required' }, 400);
  }
  let steps: WorkflowStep[];
  try {
    steps = validateSteps(body.steps ?? []);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }

  const id = newWorkflowId();
  db.prepare(
    `INSERT INTO workflows (id, workspace_id, name, description, steps) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, workspaceId, body.name.trim(), body.description ?? null, JSON.stringify(steps));

  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as WorkflowRecord;
  return c.json(rowToWorkflow(row), 201);
});

// GET single
workflowsRouter.get('/:id', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(c.req.param('id')) as
    | WorkflowRecord
    | undefined;
  if (!row || row.workspace_id !== workspaceId) {
    return c.json({ error: 'Workflow not found' }, 404);
  }
  return c.json(rowToWorkflow(row));
});

// PATCH update
workflowsRouter.patch('/:id', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as
    | WorkflowRecord
    | undefined;
  if (!row || row.workspace_id !== workspaceId) {
    return c.json({ error: 'Workflow not found' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    description?: string | null;
    steps?: unknown;
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ error: 'name must be a non-empty string' }, 400);
    }
    sets.push('name = ?');
    params.push(body.name.trim());
  }
  if (body.description !== undefined) {
    sets.push('description = ?');
    params.push(body.description);
  }
  if (body.steps !== undefined) {
    try {
      const steps = validateSteps(body.steps);
      sets.push('steps = ?');
      params.push(JSON.stringify(steps));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  }

  if (sets.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  sets.push(`updated_at = datetime('now')`);
  params.push(id);
  db.prepare(`UPDATE workflows SET ${sets.join(', ')} WHERE id = ?`).run(...params);

  const updated = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as WorkflowRecord;
  return c.json(rowToWorkflow(updated));
});

// DELETE
workflowsRouter.delete('/:id', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as
    | WorkflowRecord
    | undefined;
  if (!row || row.workspace_id !== workspaceId) {
    return c.json({ error: 'Workflow not found' }, 404);
  }
  db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
  return c.json({ ok: true });
});

// ---------- runs ----------

// POST start a run
workflowsRouter.post('/:id/run', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as
    | WorkflowRecord
    | undefined;
  if (!row || row.workspace_id !== workspaceId) {
    return c.json({ error: 'Workflow not found' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as { inputs?: Record<string, unknown> };
  const inputs = body.inputs ?? {};

  let runId: string;
  try {
    runId = startWorkflowRun(id, inputs);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }

  return c.json({ run_id: runId }, 202);
});

// GET runs for a workflow
workflowsRouter.get('/:id/runs', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as
    | WorkflowRecord
    | undefined;
  if (!row || row.workspace_id !== workspaceId) {
    return c.json({ error: 'Workflow not found' }, 404);
  }

  const runs = db
    .prepare('SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT 50')
    .all(id) as WorkflowRunRecord[];
  return c.json(runs.map(rowToRun));
});

// ---------- /api/workflow-runs ----------

// GET single run
workflowRunsRouter.get('/:runId', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const runId = c.req.param('runId');
  const row = getWorkflowRun(runId);
  if (!row) return c.json({ error: 'Run not found' }, 404);
  // Enforce workspace isolation via the parent workflow.
  const workflow = getWorkflow(row.workflow_id);
  if (!workflow || workflow.workspace_id !== workspaceId) {
    return c.json({ error: 'Run not found' }, 404);
  }
  return c.json(rowToRun(row));
});

// POST resume
workflowRunsRouter.post('/:runId/resume', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const runId = c.req.param('runId');
  const row = getWorkflowRun(runId);
  if (!row) return c.json({ error: 'Run not found' }, 404);
  const workflow = getWorkflow(row.workflow_id);
  if (!workflow || workflow.workspace_id !== workspaceId) {
    return c.json({ error: 'Run not found' }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as { input?: Record<string, unknown> };
  const humanInput = body.input ?? {};

  try {
    resumeWorkflowRun(runId, humanInput);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }

  const updated = getWorkflowRun(runId);
  return c.json(rowToRun(updated!));
});
