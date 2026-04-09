import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Play, Trash2, ArrowLeft, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import type { Workflow, WorkflowRun, WorkflowStep } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

// ---------------------------------------------------------------------------
// Minimal workflows page. Two views:
//   1. List of workflows (create / pick one)
//   2. Workflow detail (edit steps JSON, run, watch runs, resume paused runs)
// ---------------------------------------------------------------------------

export function Workflows() {
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadAll = useCallback(() => {
    api
      .listWorkflows()
      .then((wfs) => {
        setWorkflows(wfs);
        setErr(null);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (selectedId) {
    return (
      <WorkflowDetail
        workflowId={selectedId}
        onBack={() => {
          setSelectedId(null);
          loadAll();
        }}
      />
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Workflows chain multiple app actions together with logic and human checkpoints. Use them to build recipes that call apps in sequence.
          </p>
        </div>
        <NewWorkflowButton onCreated={loadAll} />
      </div>

      {err && (
        <Card>
          <CardContent className="py-3 text-sm text-destructive">{err}</CardContent>
        </Card>
      )}

      {workflows === null ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : workflows.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No workflows yet. Create one to get started.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {workflows.map((wf) => (
            <button
              key={wf.id}
              type="button"
              onClick={() => setSelectedId(wf.id)}
              className="w-full text-left border border-border bg-card hover:bg-muted rounded-lg px-4 py-3 transition-colors"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-sm">{wf.name}</p>
                  {wf.description && (
                    <p className="text-xs text-muted-foreground mt-0.5 truncate">
                      {wf.description}
                    </p>
                  )}
                </div>
                <Badge variant="outline" className="text-[10px] shrink-0">
                  {wf.steps.length} {wf.steps.length === 1 ? "step" : "steps"}
                </Badge>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// New workflow (tiny modal-ish inline form)
// ---------------------------------------------------------------------------

function NewWorkflowButton({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleCreate() {
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      // Start with a single no-op step that the user can edit.
      const steps: WorkflowStep[] = [
        {
          id: "step1",
          name: "First step",
          type: "human-approval",
          message: "Replace me with a real step",
        },
      ];
      await api.createWorkflow({
        name: name.trim(),
        description: description.trim() || undefined,
        steps,
      });
      setName("");
      setDescription("");
      setOpen(false);
      onCreated();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-4 mr-1.5" />
        New workflow
      </Button>
    );
  }

  return (
    <Card className="w-80">
      <CardHeader>
        <CardTitle className="text-sm">New workflow</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label>Name</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="My workflow"
            autoFocus
          />
        </div>
        <div className="space-y-1.5">
          <Label>Description</Label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional"
          />
        </div>
        {err && <p className="text-xs text-destructive">{err}</p>}
        <div className="flex gap-2 justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={handleCreate}
            disabled={!name.trim() || busy}
          >
            Create
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Workflow detail: edit steps, run, watch runs, resume paused
// ---------------------------------------------------------------------------

function WorkflowDetail({
  workflowId,
  onBack,
}: {
  workflowId: string;
  onBack: () => void;
}) {
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [stepsText, setStepsText] = useState("");
  const [nameText, setNameText] = useState("");
  const [descText, setDescText] = useState("");
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [runInitialText, setRunInitialText] = useState("{}");
  const [runErr, setRunErr] = useState<string | null>(null);

  const loadWorkflow = useCallback(() => {
    api.getWorkflow(workflowId).then((wf) => {
      setWorkflow(wf);
      setStepsText(JSON.stringify(wf.steps, null, 2));
      setNameText(wf.name);
      setDescText(wf.description ?? "");
    });
  }, [workflowId]);

  const loadRuns = useCallback(() => {
    api
      .listWorkflowRuns(workflowId)
      .then(setRuns)
      .catch(() => {});
  }, [workflowId]);

  useEffect(() => {
    loadWorkflow();
    loadRuns();
  }, [loadWorkflow, loadRuns]);

  // Poll runs every 1.5s so in-progress runs update.
  useEffect(() => {
    const t = setInterval(loadRuns, 1500);
    return () => clearInterval(t);
  }, [loadRuns]);

  async function handleSave() {
    setSaving(true);
    setSaveErr(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(stepsText);
      } catch {
        throw new Error("steps must be valid JSON");
      }
      await api.updateWorkflow(workflowId, {
        name: nameText.trim(),
        description: descText.trim() || null,
        steps: parsed as WorkflowStep[],
      });
      loadWorkflow();
    } catch (e) {
      setSaveErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirm(`Delete workflow "${workflow?.name}"?`)) return;
    try {
      await api.deleteWorkflow(workflowId);
      onBack();
    } catch (e) {
      setSaveErr((e as Error).message);
    }
  }

  async function handleRun() {
    setRunErr(null);
    try {
      let inputs: Record<string, unknown> = {};
      if (runInitialText.trim()) {
        try {
          inputs = JSON.parse(runInitialText) as Record<string, unknown>;
        } catch {
          throw new Error("initial inputs must be valid JSON");
        }
      }
      const { run_id } = await api.startWorkflowRun(workflowId, inputs);
      setActiveRunId(run_id);
      loadRuns();
    } catch (e) {
      setRunErr((e as Error).message);
    }
  }

  if (!workflow) {
    return (
      <div className="py-6">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="size-4 mr-1" /> Back
        </Button>
        <p className="text-sm text-muted-foreground mt-4">Loading...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4 mr-1" /> Workflows
          </Button>
          <span className="text-muted-foreground">/</span>
          <h1 className="text-xl font-semibold tracking-tight">{workflow.name}</h1>
        </div>
        <Button variant="ghost" size="sm" onClick={handleDelete}>
          <Trash2 className="size-3.5 mr-1" /> Delete
        </Button>
      </div>

      {/* Editor */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Workflow definition</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input value={nameText} onChange={(e) => setNameText(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Input value={descText} onChange={(e) => setDescText(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Steps (JSON)</Label>
            <textarea
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              className="w-full h-64 rounded-md border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
              spellCheck={false}
            />
            <p className="text-[10px] text-muted-foreground">
              Use <code>{"{{$.initial.key}}"}</code> and <code>{"{{$.stepId.outputs.foo}}"}</code> for interpolation.
            </p>
          </div>
          {saveErr && <p className="text-xs text-destructive">{saveErr}</p>}
          <div className="flex justify-end">
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Run form */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Run</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label>Initial inputs (JSON)</Label>
            <textarea
              value={runInitialText}
              onChange={(e) => setRunInitialText(e.target.value)}
              className="w-full h-24 rounded-md border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
              spellCheck={false}
              placeholder='{"url": "https://example.com"}'
            />
          </div>
          {runErr && <p className="text-xs text-destructive">{runErr}</p>}
          <div className="flex justify-end">
            <Button size="sm" onClick={handleRun}>
              <Play className="size-3.5 mr-1" /> Start run
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Runs list */}
      <RunsList
        runs={runs}
        activeRunId={activeRunId}
        onSelect={setActiveRunId}
        onResumed={loadRuns}
        workflow={workflow}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Runs list + detail with resume UI
// ---------------------------------------------------------------------------

function RunsList({
  runs,
  activeRunId,
  onSelect,
  onResumed,
  workflow,
}: {
  runs: WorkflowRun[];
  activeRunId: string | null;
  onSelect: (id: string | null) => void;
  onResumed: () => void;
  workflow: Workflow;
}) {
  const activeRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) ?? null,
    [runs, activeRunId],
  );

  // Poll the active run every 1s for live step-by-step updates.
  const [activeRunLive, setActiveRunLive] = useState<WorkflowRun | null>(null);
  useEffect(() => {
    if (!activeRunId) {
      setActiveRunLive(null);
      return;
    }
    let alive = true;
    const tick = () => {
      api
        .getWorkflowRun(activeRunId)
        .then((r) => {
          if (alive) setActiveRunLive(r);
        })
        .catch(() => {});
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [activeRunId]);

  const liveRun = activeRunLive ?? activeRun;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          Runs
          <RefreshCw className="size-3 text-muted-foreground" />
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {runs.length === 0 ? (
          <p className="text-xs text-muted-foreground">No runs yet.</p>
        ) : (
          <div className="space-y-1">
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => onSelect(run.id)}
                className={`w-full text-left flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border text-xs transition-colors ${
                  activeRunId === run.id
                    ? "border-foreground/20 bg-muted"
                    : "border-border hover:bg-muted/50"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <StatusBadge status={run.status} />
                  <span className="font-mono text-[10px] text-muted-foreground truncate">
                    {run.id}
                  </span>
                </div>
                <span className="text-[10px] text-muted-foreground shrink-0">
                  step {run.current_step + 1}/{workflow.steps.length}
                </span>
              </button>
            ))}
          </div>
        )}

        {liveRun && (
          <RunDetail run={liveRun} workflow={workflow} onResumed={onResumed} />
        )}
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }: { status: WorkflowRun["status"] }) {
  const color =
    status === "success"
      ? "text-emerald-700 bg-emerald-50 border-emerald-200"
      : status === "error"
      ? "text-red-700 bg-red-50 border-red-200"
      : status === "paused"
      ? "text-amber-700 bg-amber-50 border-amber-200"
      : status === "running"
      ? "text-blue-700 bg-blue-50 border-blue-200"
      : "text-muted-foreground bg-muted border-border";
  return (
    <span className={`inline-flex items-center rounded-sm border px-1.5 py-0 text-[9px] uppercase tracking-wider ${color}`}>
      {status}
    </span>
  );
}

function RunDetail({
  run,
  workflow,
  onResumed,
}: {
  run: WorkflowRun;
  workflow: Workflow;
  onResumed: () => void;
}) {
  const currentStep = workflow.steps[run.current_step];

  return (
    <div className="border border-border rounded-md p-3 space-y-2 bg-card/50">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <StatusBadge status={run.status} />
          <span className="font-mono text-[10px] text-muted-foreground">{run.id}</span>
        </div>
        <span className="text-[10px] text-muted-foreground">
          {new Date(run.started_at).toLocaleTimeString()}
        </span>
      </div>

      {run.error && (
        <div className="text-xs text-destructive bg-red-50 border border-red-200 rounded px-2 py-1.5">
          {run.error}
        </div>
      )}

      {run.status === "paused" && currentStep?.type === "human-approval" && (
        <HumanApprovalForm run={run} step={currentStep} onResumed={onResumed} />
      )}

      <div className="space-y-1">
        <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
          State
        </p>
        <pre className="text-[10px] font-mono bg-muted rounded p-2 overflow-x-auto max-h-80">
          {JSON.stringify(run.state, null, 2)}
        </pre>
      </div>
    </div>
  );
}

function HumanApprovalForm({
  run,
  step,
  onResumed,
}: {
  run: WorkflowRun;
  step: Extract<WorkflowStep, { type: "human-approval" }>;
  onResumed: () => void;
}) {
  // Build a default payload matching input_schema (booleans default to false,
  // strings default to ""). User can edit freely.
  const defaultPayload = useMemo(() => {
    const out: Record<string, unknown> = {};
    if (step.input_schema) {
      for (const [k, v] of Object.entries(step.input_schema)) {
        if (v === "boolean") out[k] = false;
        else if (v === "number") out[k] = 0;
        else out[k] = "";
      }
    } else {
      out.approved = true;
    }
    return out;
  }, [step]);

  const [payloadText, setPayloadText] = useState(JSON.stringify(defaultPayload, null, 2));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleResume() {
    setBusy(true);
    setErr(null);
    try {
      const parsed = JSON.parse(payloadText) as Record<string, unknown>;
      await api.resumeWorkflowRun(run.id, parsed);
      onResumed();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border border-amber-200 bg-amber-50 rounded p-3 space-y-2">
      <p className="text-xs font-medium text-amber-900">
        Paused: {step.name}
      </p>
      {run.pause_reason && (
        <p className="text-xs text-amber-800">{run.pause_reason}</p>
      )}
      <div className="space-y-1.5">
        <Label className="text-[10px]">Response (JSON)</Label>
        <textarea
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          className="w-full h-24 rounded-md border border-amber-300 bg-white px-2 py-1.5 text-[10px] font-mono focus:outline-none focus:ring-2 focus:ring-amber-400"
          spellCheck={false}
        />
      </div>
      {err && <p className="text-[10px] text-destructive">{err}</p>}
      <div className="flex justify-end">
        <Button size="sm" onClick={handleResume} disabled={busy}>
          {busy ? "Resuming..." : "Resume"}
        </Button>
      </div>
    </div>
  );
}
