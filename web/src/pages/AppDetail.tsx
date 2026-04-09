import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api";
import type { AppSummary, RunRecord } from "@/lib/types";
import { RunForm } from "@/components/RunForm";
import { OutputPanel, type RunViewModel } from "@/components/OutputPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/StatusDot";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ArrowLeft, Trash2 } from "lucide-react";

function toViewModel(run: RunRecord): RunViewModel {
  return {
    id: run.id,
    status: run.status,
    outputs: run.outputs,
    logs: run.logs,
    error_type: run.error_type,
    error: run.error,
    duration_ms: run.duration_ms,
    started_at: run.started_at,
    action: run.action,
  };
}

export function AppDetail({ appId }: { appId: string }) {
  const [app, setApp] = useState<AppSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [currentRun, setCurrentRun] = useState<RunRecord | null>(null);
  const [history, setHistory] = useState<RunRecord[]>([]);

  const loadApp = useCallback(() => {
    api
      .getApp(appId)
      .then((data) => {
        setApp(data);
        const actionNames = Object.keys(data.manifest.actions);
        setActiveAction((prev) =>
          prev && data.manifest.actions[prev] ? prev : actionNames[0] ?? null,
        );
      })
      .catch((e: Error) => setErr(e.message));
  }, [appId]);

  const loadHistory = useCallback(() => {
    api
      .listRuns(appId)
      .then(setHistory)
      .catch(() => {
        /* non-fatal */
      });
  }, [appId]);

  useEffect(() => {
    loadApp();
    loadHistory();
  }, [loadApp, loadHistory]);

  // Poll the current run until it finishes.
  useEffect(() => {
    if (!currentRun) return;
    if (currentRun.status !== "pending" && currentRun.status !== "running") return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const fresh = await api.getRun(appId, currentRun.id);
        if (cancelled) return;
        setCurrentRun(fresh);
        if (fresh.status === "pending" || fresh.status === "running") {
          setTimeout(tick, 2000);
        } else {
          loadHistory();
        }
      } catch {
        if (!cancelled) setTimeout(tick, 2000);
      }
    };
    const t = setTimeout(tick, 1500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [currentRun, appId, loadHistory]);

  async function handleRun(action: string, values: Record<string, unknown>) {
    try {
      const run = await api.runAction(appId, { action, inputs: values });
      setCurrentRun(run);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleDelete() {
    if (!confirm(`Delete ${app?.name}? This removes the image and all runs.`))
      return;
    try {
      await api.deleteApp(appId);
      window.location.hash = "#/";
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        {err}
      </div>
    );
  }

  if (!app) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  const actionNames = Object.keys(app.manifest.actions);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <a
            href="#/"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-2"
          >
            <ArrowLeft className="size-3" />
            Back
          </a>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <StatusDot
              status={
                app.status === "active"
                  ? "success"
                  : app.status === "failed"
                    ? "error"
                    : "running"
              }
              size="sm"
            />
            {app.name}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{app.description}</p>
          {app.manifest.secrets_needed.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                Secrets:
              </span>
              {app.manifest.secrets_needed.map((name) => (
                <Badge key={name} variant="outline" className="text-[10px]">
                  {name}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={handleDelete}>
          <Trash2 className="size-3.5" />
          Delete
        </Button>
      </div>

      {activeAction && (
        <Tabs
          value={activeAction}
          onValueChange={(v) => setActiveAction(v as string)}
        >
          {actionNames.length > 1 && (
            <TabsList>
              {actionNames.map((name) => (
                <TabsTrigger key={name} value={name}>
                  {app.manifest.actions[name].label}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          {actionNames.map((name) => {
            const action = app.manifest.actions[name];
            return (
              <TabsContent key={name} value={name}>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <Card>
                    <CardHeader>
                      <CardTitle>Run</CardTitle>
                      {action.description && (
                        <p className="text-sm text-muted-foreground">
                          {action.description}
                        </p>
                      )}
                    </CardHeader>
                    <CardContent className="px-0">
                      <RunForm
                        inputs={action.inputs}
                        isRunning={
                          currentRun?.status === "pending" ||
                          currentRun?.status === "running"
                        }
                        submitLabel={action.label}
                        onSubmit={(values) => handleRun(name, values)}
                      />
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>Output</CardTitle>
                    </CardHeader>
                    <CardContent className="px-0">
                      <OutputPanel
                        run={currentRun ? toViewModel(currentRun) : null}
                        outputSchema={action.outputs}
                      />
                    </CardContent>
                  </Card>
                </div>
              </TabsContent>
            );
          })}
        </Tabs>
      )}

      <RunHistory
        runs={history}
        onSelect={(run) => setCurrentRun(run)}
        activeRunId={currentRun?.id ?? null}
      />
    </div>
  );
}

function RunHistory({
  runs,
  onSelect,
  activeRunId,
}: {
  runs: RunRecord[];
  onSelect: (run: RunRecord) => void;
  activeRunId: string | null;
}) {
  if (runs.length === 0) {
    return (
      <div className="text-xs text-muted-foreground">
        No runs yet. Fill the form above and click Run.
      </div>
    );
  }
  return (
    <div>
      <h2 className="text-sm font-medium mb-2">Run history</h2>
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        {runs.map((run) => (
          <button
            key={run.id}
            type="button"
            onClick={() => onSelect(run)}
            className={
              "w-full text-left flex items-center gap-3 px-3 py-2 text-sm border-b border-border last:border-b-0 transition-colors hover:bg-muted/50 " +
              (run.id === activeRunId ? "bg-muted/70" : "")
            }
          >
            <StatusDot
              status={
                run.status === "pending" || run.status === "running"
                  ? "running"
                  : run.status === "success"
                    ? "success"
                    : run.status === "timeout"
                      ? "timeout"
                      : "error"
              }
              size="sm"
            />
            <span className="font-mono text-xs">{run.action}</span>
            <span className="text-xs text-muted-foreground flex-1">
              {new Date(run.started_at).toLocaleString()}
            </span>
            {run.duration_ms != null && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {(run.duration_ms / 1000).toFixed(2)}s
              </span>
            )}
            <span className="text-xs text-muted-foreground uppercase tracking-wide">
              {run.status}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
