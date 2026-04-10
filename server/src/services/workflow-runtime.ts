import { db } from '../db.js';
import { newRunId, newWorkflowRunId } from '../lib/ids.js';
import { dispatchRun } from './runner.js';
import { notify } from './notifier.js';
import { interpolate, resolvePath, evaluateCondition } from '../lib/interpolate.js';
import type {
  AppRecord,
  NormalizedManifest,
  RunRecord,
  WorkflowRecord,
  WorkflowRunRecord,
  WorkflowRunStatus,
  WorkflowStep,
  WorkflowStepAppCall,
  WorkflowStepHttp,
  WorkflowStepTransform,
} from '../types.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Start a new workflow run. Returns the run ID immediately; execution
 * happens asynchronously.
 */
export function startWorkflowRun(
  workflowId: string,
  initialInputs: Record<string, unknown>,
): string {
  const workflow = db
    .prepare('SELECT * FROM workflows WHERE id = ?')
    .get(workflowId) as WorkflowRecord | undefined;
  if (!workflow) throw new Error(`Workflow ${workflowId} not found`);

  const runId = newWorkflowRunId();
  const initialState = { initial: initialInputs };

  db.prepare(
    `INSERT INTO workflow_runs (id, workflow_id, status, current_step, state)
     VALUES (?, ?, 'pending', 0, ?)`,
  ).run(runId, workflowId, JSON.stringify(initialState));

  // Fire-and-forget. executeNextStep catches everything.
  void executeNextStep(runId);

  return runId;
}

/**
 * Resume a paused workflow run. Saves the human input into the state under
 * the current step's ID, then continues execution.
 */
export function resumeWorkflowRun(
  runId: string,
  humanInput: Record<string, unknown>,
): void {
  const run = db
    .prepare('SELECT * FROM workflow_runs WHERE id = ?')
    .get(runId) as WorkflowRunRecord | undefined;
  if (!run) throw new Error(`Workflow run ${runId} not found`);
  if (run.status !== 'paused') {
    throw new Error(`Run is ${run.status}, can only resume paused runs`);
  }

  const workflow = db
    .prepare('SELECT * FROM workflows WHERE id = ?')
    .get(run.workflow_id) as WorkflowRecord | undefined;
  if (!workflow) throw new Error('Workflow not found');

  const steps = JSON.parse(workflow.steps) as WorkflowStep[];
  const currentStep = steps[run.current_step];
  if (!currentStep) throw new Error('Current step out of range');
  if (currentStep.type !== 'human-approval') {
    throw new Error(`Current step is ${currentStep.type}, not human-approval`);
  }

  const state = JSON.parse(run.state) as Record<string, unknown>;
  state[currentStep.id] = humanInput;

  db.prepare(
    `UPDATE workflow_runs SET status = 'running', current_step = current_step + 1, state = ?, pause_reason = NULL WHERE id = ?`,
  ).run(JSON.stringify(state), runId);

  void executeNextStep(runId);
}

// ---------------------------------------------------------------------------
// Core executor
// ---------------------------------------------------------------------------

/**
 * Execute the next step in a workflow run. Loops through steps synchronously
 * in sequence until it hits a human-approval (pause) or the end of the
 * workflow. App-call steps wait (polled) for the child app run to finish.
 */
export async function executeNextStep(runId: string): Promise<void> {
  try {
    while (true) {
      const run = db
        .prepare('SELECT * FROM workflow_runs WHERE id = ?')
        .get(runId) as WorkflowRunRecord | undefined;
      if (!run) return;

      // Mark as running on first call.
      if (run.status === 'pending') {
        db.prepare(`UPDATE workflow_runs SET status = 'running' WHERE id = ?`).run(runId);
      } else if (run.status !== 'running') {
        // Someone else paused/errored; bail.
        return;
      }

      const workflow = db
        .prepare('SELECT * FROM workflows WHERE id = ?')
        .get(run.workflow_id) as WorkflowRecord | undefined;
      if (!workflow) {
        markError(runId, 'Workflow not found');
        return;
      }

      const steps = JSON.parse(workflow.steps) as WorkflowStep[];

      // Done?
      if (run.current_step >= steps.length) {
        db.prepare(
          `UPDATE workflow_runs SET status = 'success', finished_at = datetime('now') WHERE id = ?`,
        ).run(runId);
        return;
      }

      const step = steps[run.current_step];
      const state = JSON.parse(run.state) as Record<string, unknown>;

      // Skip step when a condition is set and evaluates to false.
      if (step.condition && !evaluateCondition(step.condition, state)) {
        state[step.id] = { _skipped: true, reason: 'condition false' };
        db.prepare(
          `UPDATE workflow_runs SET state = ?, current_step = current_step + 1 WHERE id = ?`,
        ).run(JSON.stringify(state), runId);
        continue;
      }

      // Dispatch on step type.
      if (step.type === 'human-approval') {
        const pauseMsg = step.message
          ? (interpolate(step.message, state) as string)
          : `Waiting for approval: ${step.name}`;
        db.prepare(
          `UPDATE workflow_runs SET status = 'paused', pause_reason = ? WHERE id = ?`,
        ).run(pauseMsg, runId);
        notify(workflow.workspace_id, 'workflow_paused', {
          workflow_name: workflow.name,
          step_name: step.name,
          pause_reason: pauseMsg,
          workflow_run_id: runId,
        });
        return;
      }

      let output: unknown;
      try {
        if (step.type === 'app-call') {
          output = await executeAppCall(step, state, workflow.workspace_id);
        } else if (step.type === 'http') {
          output = await executeHttp(step, state);
        } else if (step.type === 'transform') {
          output = executeTransform(step, state);
        } else {
          throw new Error(`Unknown step type: ${(step as { type: string }).type}`);
        }
      } catch (err) {
        const e = err as Error;
        markError(runId, `Step "${step.name}" failed: ${e.message}`);
        return;
      }

      // Save step output + advance.
      state[step.id] = output;
      db.prepare(
        `UPDATE workflow_runs SET state = ?, current_step = current_step + 1 WHERE id = ?`,
      ).run(JSON.stringify(state), runId);
    }
  } catch (err) {
    const e = err as Error;
    markError(runId, e.message || 'Runtime crashed');
  }
}

function markError(runId: string, message: string): void {
  db.prepare(
    `UPDATE workflow_runs SET status = 'error', error = ?, finished_at = datetime('now') WHERE id = ?`,
  ).run(message, runId);
}

// ---------------------------------------------------------------------------
// Step executors
// ---------------------------------------------------------------------------

async function executeAppCall(
  step: WorkflowStepAppCall,
  state: Record<string, unknown>,
  workspaceId: string,
): Promise<unknown> {
  // Resolve the app: id takes precedence over hint.
  let app: AppRecord | undefined;
  if (step.app_id) {
    app = db.prepare('SELECT * FROM apps WHERE id = ?').get(step.app_id) as AppRecord | undefined;
  } else if (step.app_slug_or_hint) {
    const hint = step.app_slug_or_hint.toLowerCase();
    app = db
      .prepare(
        `SELECT * FROM apps WHERE workspace_id = ? AND LOWER(name) LIKE ? ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(workspaceId, `%${hint}%`) as AppRecord | undefined;
  }
  if (!app) {
    throw new Error(
      `App not found (app_id=${step.app_id ?? '-'}, hint=${step.app_slug_or_hint ?? '-'})`,
    );
  }
  if (app.status !== 'active') {
    throw new Error(`App "${app.name}" is ${app.status}, cannot run`);
  }

  const manifest = JSON.parse(app.manifest) as NormalizedManifest;
  const actionNames = Object.keys(manifest.actions);
  let actionName = step.action;
  if (!actionName) {
    if (manifest.actions.run) actionName = 'run';
    else if (actionNames.length === 1) actionName = actionNames[0];
    else throw new Error(`App "${app.name}" has multiple actions; pick one: ${actionNames.join(', ')}`);
  }
  if (!manifest.actions[actionName]) {
    throw new Error(`Action "${actionName}" not found on "${app.name}". Available: ${actionNames.join(', ')}`);
  }

  const rawInputs = step.inputs ?? {};
  const interpolated = interpolate(rawInputs, state) as Record<string, unknown>;

  // Create a child run row + dispatch via the existing runner.
  const childRunId = newRunId();
  db.prepare(
    `INSERT INTO runs (id, app_id, action, inputs, status, triggered_by, environment)
     VALUES (?, ?, ?, ?, 'pending', 'api', 'production')`,
  ).run(childRunId, app.id, actionName, JSON.stringify(interpolated));

  dispatchRun(app, manifest, childRunId, actionName, interpolated, 'production');

  // Poll the run row until terminal. dispatchRun is fire-and-forget so we
  // watch the DB record.
  const result = await waitForRun(childRunId, 5 * 60 * 1000); // 5 min cap
  if (result.status !== 'success') {
    const errMsg = result.error || `Child run ended with status ${result.status}`;
    throw new Error(errMsg);
  }

  return {
    run_id: childRunId,
    app_id: app.id,
    action: actionName,
    outputs: result.outputs ? JSON.parse(result.outputs) : null,
    duration_ms: result.duration_ms,
  };
}

function waitForRun(runId: string, timeoutMs: number): Promise<RunRecord> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRecord | undefined;
      if (!row) {
        reject(new Error('Child run disappeared'));
        return;
      }
      if (row.status === 'success' || row.status === 'error' || row.status === 'timeout') {
        resolve(row);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('Child run timed out waiting'));
        return;
      }
      setTimeout(tick, 500);
    };
    tick();
  });
}

async function executeHttp(
  step: WorkflowStepHttp,
  state: Record<string, unknown>,
): Promise<unknown> {
  const url = interpolate(step.url, state) as string;
  if (typeof url !== 'string') throw new Error('http step: url did not resolve to a string');
  const method = step.method || 'GET';
  const headers = (interpolate(step.headers ?? {}, state) as Record<string, string>) || {};
  const bodyRaw = step.body != null ? interpolate(step.body, state) : undefined;

  const init: RequestInit = { method, headers };
  if (bodyRaw != null && method !== 'GET') {
    if (typeof bodyRaw === 'string') {
      init.body = bodyRaw;
    } else {
      init.body = JSON.stringify(bodyRaw);
      if (!headers['content-type'] && !headers['Content-Type']) {
        (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
      }
    }
  }

  const res = await fetch(url, init);
  const contentType = res.headers.get('content-type') || '';
  let body: unknown;
  if (contentType.includes('application/json')) {
    body = await res.json().catch(() => null);
  } else {
    body = await res.text();
  }
  return { status: res.status, ok: res.ok, body };
}

function executeTransform(
  step: WorkflowStepTransform,
  state: Record<string, unknown>,
): unknown {
  // expression is a dot-path against the state (e.g. "step1.outputs.foo.bar").
  // No arbitrary eval. No operators. Just a path lookup.
  const resolved = resolvePath(state, step.expression);
  if (resolved === undefined) {
    throw new Error(`transform: path "${step.expression}" resolved to undefined`);
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Helpers for routes
// ---------------------------------------------------------------------------

export function getWorkflowRun(runId: string): WorkflowRunRecord | undefined {
  return db
    .prepare('SELECT * FROM workflow_runs WHERE id = ?')
    .get(runId) as WorkflowRunRecord | undefined;
}

export function getWorkflow(workflowId: string): WorkflowRecord | undefined {
  return db
    .prepare('SELECT * FROM workflows WHERE id = ?')
    .get(workflowId) as WorkflowRecord | undefined;
}
