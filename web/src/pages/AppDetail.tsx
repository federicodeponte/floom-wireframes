import { useEffect, useState, useCallback, useMemo } from "react";
import { api } from "@/lib/api";
import type { AppSummary, RunRecord, SecretSummary } from "@/lib/types";
import { RunForm } from "@/components/RunForm";
import { OutputPanel, OutputBlock, type RunViewModel } from "@/components/OutputPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusDot } from "@/components/ui/StatusDot";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ArrowLeft, Trash2, ChevronDown, ChevronRight, History, KeyRound, Share2, Copy, Check, Link } from "lucide-react";

const HISTORY_TAB = "__history__";
const SECRETS_TAB = "__secrets__";

// Emerald primary button styling, matches the login page CTA.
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

export function AppDetail({ appId }: { appId: string }) {
  const [app, setApp] = useState<AppSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  // Track the current/latest run for each action so switching tabs does not
  // lose the output panel.
  const [currentRunByAction, setCurrentRunByAction] = useState<
    Record<string, RunRecord>
  >({});
  const [history, setHistory] = useState<RunRecord[]>([]);

  const loadApp = useCallback(() => {
    api
      .getApp(appId)
      .then((data) => {
        setApp(data);
        const actionNames = Object.keys(data.manifest.actions);
        setActiveTab((prev) => {
          if (prev === HISTORY_TAB) return prev;
          if (prev && data.manifest.actions[prev]) return prev;
          return actionNames[0] ?? null;
        });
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

  // Poll any action's current run until it finishes.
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
          const fresh = await api.getRun(appId, runId);
          if (cancelled) return;
          setCurrentRunByAction((prev) => ({ ...prev, [action]: fresh }));
          if (fresh.status === "pending" || fresh.status === "running") {
            timers.push(setTimeout(tick, 2000));
          } else {
            loadHistory();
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
    // Only re-run when the set of pending run IDs changes, not on every poll
    // tick (which would otherwise reset the poll loop immediately).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    Object.entries(currentRunByAction)
      .filter(([, r]) => r.status === "pending" || r.status === "running")
      .map(([a, r]) => `${a}:${r.id}`)
      .join(","),
    appId,
    loadHistory,
  ]);

  async function handleRun(action: string, values: Record<string, unknown>) {
    try {
      const run = await api.runAction(appId, { action, inputs: values });
      setCurrentRunByAction((prev) => ({ ...prev, [action]: run }));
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
        <div className="flex items-center gap-2">
          <SharePopover app={app} onUpdate={loadApp} />
          <Button variant="ghost" size="sm" onClick={handleDelete}>
            <Trash2 className="size-3.5" />
            Delete
          </Button>
        </div>
      </div>

      {activeTab && actionNames.length > 0 && (
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as string)}>
          <TabsList variant="line" className="h-auto">
            {actionNames.map((name) => (
              <TabsTrigger key={name} value={name}>
                {app.manifest.actions[name].label}
              </TabsTrigger>
            ))}
            <TabsTrigger value={SECRETS_TAB}>
              <KeyRound className="size-3.5" />
              Secrets
            </TabsTrigger>
            <TabsTrigger value={HISTORY_TAB}>
              <History className="size-3.5" />
              History
              {history.length > 0 && (
                <span className="ml-1 text-[10px] text-muted-foreground tabular-nums">
                  {history.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          {actionNames.map((name) => {
            const action = app.manifest.actions[name];
            const currentRun = currentRunByAction[name] ?? null;
            const isRunning =
              currentRun?.status === "pending" ||
              currentRun?.status === "running";
            return (
              <TabsContent key={name} value={name} className="pt-6">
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
                        appId={appId}
                      />
                    </CardContent>
                  </Card>
                </div>
              </TabsContent>
            );
          })}

          <TabsContent value={SECRETS_TAB} className="pt-6">
            <AppSecrets appId={appId} secretsNeeded={app.manifest.secrets_needed} />
          </TabsContent>

          <TabsContent value={HISTORY_TAB} className="pt-6">
            <div className="mb-5">
              <h2
                className="text-xl font-semibold tracking-tight"
                style={{ color: "#161512" }}
              >
                Run history
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                All runs across every action, newest first. Click a row to
                inspect its inputs and outputs.
              </p>
            </div>
            <HistoryList runs={history} app={app} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function SharePopover({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [toggling, setToggling] = useState(false);
  const [copied, setCopied] = useState(false);
  const isPublic = app.public_access === 1;
  const publicUrl = app.published_slug
    ? `${window.location.origin}/#/p/${app.published_slug}`
    : null;

  async function handleToggle() {
    setToggling(true);
    try {
      if (isPublic) {
        await api.unpublishApp(app.id);
      } else {
        await api.publishApp(app.id);
      }
      onUpdate();
    } catch {
      // non-fatal
    } finally {
      setToggling(false);
    }
  }

  function handleCopy() {
    if (!publicUrl) return;
    navigator.clipboard.writeText(publicUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm">
            <Share2 className="size-3.5" />
            Share
          </Button>
        }
      />
      <PopoverContent align="end" className="w-80" showCloseButton={false}>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Link className="size-3.5 text-muted-foreground" />
              <span className="text-sm font-medium">Public access</span>
            </div>
            <Switch
              checked={isPublic}
              onCheckedChange={handleToggle}
              disabled={toggling}
              size="sm"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {isPublic
              ? "Anyone with the link can run this app."
              : "Only you can access this app."}
          </p>
          {isPublic && publicUrl && (
            <div className="flex items-center gap-2">
              <Input
                value={publicUrl}
                readOnly
                className="text-xs h-8 font-mono"
                onClick={(e) => (e.target as HTMLInputElement).select()}
              />
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 h-8 px-2"
                onClick={handleCopy}
              >
                {copied ? (
                  <Check className="size-3.5" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AppSecrets({
  appId,
  secretsNeeded,
}: {
  appId: string;
  secretsNeeded: string[];
}) {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .listSecrets(appId)
      .then(setSecrets)
      .catch((e: Error) => setErr(e.message));
  }, [appId]);

  useEffect(load, [load]);

  const appSecrets = secrets.filter((s) => s.app_id === appId);
  const globalSecrets = secrets.filter((s) => s.app_id === null);

  // Names that have per-app overrides.
  const appSecretNames = new Set(appSecrets.map((s) => s.name));

  // Secrets the manifest needs but are not provided by either scope.
  const allProvidedNames = new Set(secrets.map((s) => s.name));
  const missingSecrets = secretsNeeded.filter((n) => !allProvidedNames.has(n));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      await api.setSecret(name.trim(), value, appId);
      setName("");
      setValue("");
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleDelete(s: SecretSummary) {
    if (!confirm(`Delete per-app secret ${s.name}?`)) return;
    try {
      await api.deleteSecret(s.name, appId);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="mb-5">
        <h2
          className="text-xl font-semibold tracking-tight"
          style={{ color: "#161512" }}
        >
          Secrets
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Per-app secrets override global secrets with the same name at runtime.
        </p>
      </div>

      {missingSecrets.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 p-3">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mb-1">
            Missing secrets declared by manifest:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {missingSecrets.map((n) => (
              <Badge
                key={n}
                variant="outline"
                className="text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-400"
              >
                {n}
              </Badge>
            ))}
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Add per-app secret</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label>Name (UPPER_SNAKE_CASE)</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder="GEMINI_API_KEY"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>Value</Label>
              <Input
                type="password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="sk-..."
                required
              />
            </div>
            {err && <p className="text-xs text-destructive">{err}</p>}
            <Button type="submit" disabled={!name || !value}>
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      {appSecrets.length > 0 && (
        <div>
          <h3 className="text-sm font-medium mb-2">
            Per-app ({appSecrets.length})
          </h3>
          <div className="rounded-lg border border-border bg-card">
            {appSecrets.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0"
              >
                <div>
                  <p className="font-mono text-xs">{s.name}</p>
                  <p className="text-[10px] text-muted-foreground">
                    added {new Date(s.created_at).toLocaleString()}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleDelete(s)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {globalSecrets.length > 0 && (
        <div>
          <h3 className="text-sm font-medium mb-2">
            Inherited from global ({globalSecrets.length})
          </h3>
          <div className="rounded-lg border border-border bg-card opacity-60">
            {globalSecrets.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0"
              >
                <div className="flex items-center gap-2">
                  <div>
                    <p className="font-mono text-xs">{s.name}</p>
                    <p className="text-[10px] text-muted-foreground">
                      added {new Date(s.created_at).toLocaleString()}
                    </p>
                  </div>
                  <Badge variant="outline" className="text-[10px]">
                    Global
                  </Badge>
                  {appSecretNames.has(s.name) && (
                    <Badge variant="secondary" className="text-[10px]">
                      Overridden
                    </Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function HistoryList({ runs, app }: { runs: RunRecord[]; app: AppSummary }) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const sorted = useMemo(() => {
    return [...runs].sort(
      (a, b) =>
        new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
    );
  }, [runs]);

  if (sorted.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
        <p className="text-sm text-muted-foreground">
          No runs yet. Pick an action tab and run it to see history here.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      {sorted.map((run) => {
        const isOpen = expanded === run.id;
        const actionSpec = app.manifest.actions[run.action];
        return (
          <div
            key={run.id}
            className="border-b border-border last:border-b-0"
          >
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : run.id)}
              className="w-full text-left flex items-center gap-3 px-3 py-2 text-sm transition-colors hover:bg-muted/50"
              aria-expanded={isOpen}
            >
              {isOpen ? (
                <ChevronDown className="size-3.5 text-muted-foreground" />
              ) : (
                <ChevronRight className="size-3.5 text-muted-foreground" />
              )}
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
              <span className="font-mono text-xs">
                {actionSpec?.label ?? run.action}
              </span>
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
            {isOpen && (
              <RunDetail run={run} app={app} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function RunDetail({ run, app }: { run: RunRecord; app: AppSummary }) {
  const actionSpec = app.manifest.actions[run.action];
  const inputEntries = run.inputs ? Object.entries(run.inputs) : [];

  return (
    <div className="border-t border-border bg-muted/20 px-4 py-4 space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          Inputs
        </p>
        {inputEntries.length === 0 ? (
          <p className="text-xs text-muted-foreground">No inputs.</p>
        ) : (
          <dl className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            {inputEntries.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="font-mono text-muted-foreground">{key}</dt>
                <dd className="font-mono break-words">
                  {formatInputValue(value)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          Outputs
        </p>
        {run.status === "success" && run.outputs ? (
          <div className="space-y-3">
            {Object.entries(run.outputs).map(([name, value]) => {
              const manifestOut = actionSpec?.outputs.find(
                (o) => o.name === name,
              );
              return (
                <OutputBlock
                  key={name}
                  name={name}
                  value={value}
                  manifestType={manifestOut?.type}
                />
              );
            })}
          </div>
        ) : run.status === "error" || run.status === "timeout" ? (
          <div className="text-xs text-destructive font-mono whitespace-pre-wrap break-words">
            {run.error || run.logs || "Run failed."}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Still {run.status}...
          </p>
        )}
      </div>
    </div>
  );
}

function formatInputValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") {
    return value.length > 200 ? `${value.slice(0, 200)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "object" && value !== null && "filename" in value) {
    const f = value as { filename?: unknown };
    return typeof f.filename === "string" ? `[file] ${f.filename}` : "[file]";
  }
  try {
    const json = JSON.stringify(value);
    return json.length > 200 ? `${json.slice(0, 200)}…` : json;
  } catch {
    return String(value);
  }
}
