import { useEffect, useState, useCallback } from "react";
import { publicApi } from "@/lib/api";
import type { RunRecord, ActionSpec } from "@/lib/types";
import { RunForm } from "@/components/RunForm";
import { OutputPanel, type RunViewModel } from "@/components/OutputPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

const EMERALD_BUTTON_CLASS =
  "bg-emerald-600 hover:bg-emerald-700 text-white border-0";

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

type PublicApp = {
  id: string;
  name: string;
  description: string;
  manifest: {
    name: string;
    description: string;
    actions: Record<string, ActionSpec>;
    manifest_version: string;
  };
  status: string;
  published_slug: string;
};

export function PublicRun({ slug }: { slug: string }) {
  const [app, setApp] = useState<PublicApp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [currentRunByAction, setCurrentRunByAction] = useState<
    Record<string, RunRecord>
  >({});

  const loadApp = useCallback(() => {
    publicApi
      .getApp(slug)
      .then((data) => {
        setApp(data);
        const actionNames = Object.keys(data.manifest.actions);
        setActiveTab((prev) => {
          if (prev && data.manifest.actions[prev]) return prev;
          return actionNames[0] ?? null;
        });
      })
      .catch((e: Error) => setErr(e.message));
  }, [slug]);

  useEffect(() => {
    loadApp();
  }, [loadApp]);

  // Poll pending/running runs
  useEffect(() => {
    const pendingEntries = Object.entries(currentRunByAction).filter(
      ([, run]) => run.status === "pending" || run.status === "running",
    );
    if (pendingEntries.length === 0) return;
    let cancelled = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const pollOne = (action: string, runId: string) => {
      const tick = async () => {
        if (cancelled) return;
        try {
          const fresh = await publicApi.getRun(slug, runId);
          if (cancelled) return;
          setCurrentRunByAction((prev) => ({ ...prev, [action]: fresh }));
          if (fresh.status === "pending" || fresh.status === "running") {
            timers.push(setTimeout(tick, 2000));
          }
        } catch {
          if (!cancelled) timers.push(setTimeout(tick, 2000));
        }
      };
      timers.push(setTimeout(tick, 1500));
    };
    for (const [action, run] of pendingEntries) {
      pollOne(action, run.id);
    }
    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    Object.entries(currentRunByAction)
      .filter(([, r]) => r.status === "pending" || r.status === "running")
      .map(([a, r]) => `${a}:${r.id}`)
      .join(","),
    slug,
  ]);

  async function handleRun(action: string, values: Record<string, unknown>) {
    try {
      const run = await publicApi.runApp(slug, { action, inputs: values });
      setCurrentRunByAction((prev) => ({ ...prev, [action]: run }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleRefine(action: string, parentRunId: string, feedback: string) {
    try {
      const parentRun = currentRunByAction[action];
      const originalInputs = parentRun?.inputs ?? {};
      const run = await publicApi.runApp(slug, {
        action,
        inputs: originalInputs,
        parent_run_id: parentRunId,
        feedback,
      });
      setCurrentRunByAction((prev) => ({ ...prev, [action]: run }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (err) {
    return (
      <div
        className="min-h-screen w-full flex items-center justify-center px-4"
        style={{ backgroundColor: "#fafaf7" }}
      >
        <div className="text-center">
          <h1
            className="text-xl font-semibold mb-2"
            style={{ color: "#161512" }}
          >
            App not found
          </h1>
          <p className="text-sm" style={{ color: "#5a5850" }}>
            This app may have been unpublished or the link is invalid.
          </p>
        </div>
      </div>
    );
  }

  if (!app) {
    return (
      <div
        className="min-h-screen w-full"
        style={{ backgroundColor: "#fafaf7" }}
      />
    );
  }

  const actionNames = Object.keys(app.manifest.actions);

  return (
    <div
      className="min-h-screen text-foreground flex flex-col"
      style={{ backgroundColor: "#fafaf7" }}
    >
      {/* Header */}
      <header
        className="border-b border-border"
        style={{ backgroundColor: "#ffffff" }}
      >
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center gap-2">
          <svg
            className="h-5 w-5"
            viewBox="0 0 48 48"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            style={{ color: "#161512" }}
          >
            <path
              d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z"
              fill="currentColor"
            />
          </svg>
          <span className="font-semibold text-lg tracking-tight">
            {app.name}
          </span>
        </div>
      </header>

      {/* Main */}
      <main className="max-w-4xl mx-auto px-6 py-8 flex-1 w-full">
        <div className="mb-6">
          <p className="text-sm text-muted-foreground">{app.description}</p>
        </div>

        {activeTab && actionNames.length > 0 && (
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as string)}
          >
            {actionNames.length > 1 && (
              <TabsList variant="line" className="h-auto">
                {actionNames.map((name) => (
                  <TabsTrigger key={name} value={name}>
                    {app.manifest.actions[name].label}
                  </TabsTrigger>
                ))}
              </TabsList>
            )}

            {actionNames.map((name) => {
              const action = app.manifest.actions[name];
              const currentRun = currentRunByAction[name] ?? null;
              const isRunning =
                currentRun?.status === "pending" ||
                currentRun?.status === "running";
              return (
                <TabsContent key={name} value={name} className="pt-6">
                  {actionNames.length > 1 && (
                    <div className="mb-5">
                      <h2
                        className="text-xl font-semibold tracking-tight"
                        style={{ color: "#161512" }}
                      >
                        {action.label}
                      </h2>
                      {action.description && (
                        <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
                          {action.description}
                        </p>
                      )}
                    </div>
                  )}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <Card>
                      <CardHeader>
                        <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                          Inputs
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="px-0 pt-0">
                        <RunForm
                          inputs={action.inputs}
                          isRunning={isRunning}
                          submitLabel={action.label}
                          submitClassName={EMERALD_BUTTON_CLASS}
                          onSubmit={(values) => handleRun(name, values)}
                        />
                      </CardContent>
                    </Card>
                    <Card className="border-emerald-600/15 bg-emerald-50/30 dark:bg-emerald-950/10">
                      <CardHeader>
                        <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                          Output
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="px-0 pt-0">
                        <OutputPanel
                          run={currentRun ? toViewModel(currentRun) : null}
                          outputSchema={action.outputs}
                          feedbackEnabled={action.feedback === true}
                          onRefine={(parentRunId, feedback) => handleRefine(name, parentRunId, feedback)}
                        />
                      </CardContent>
                    </Card>
                  </div>
                </TabsContent>
              );
            })}
          </Tabs>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-border py-4">
        <div className="max-w-4xl mx-auto px-6 text-center">
          <a
            href="https://floom.dev"
            target="_blank"
            rel="noreferrer"
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            Powered by Floom Docker
          </a>
        </div>
      </footer>
    </div>
  );
}
