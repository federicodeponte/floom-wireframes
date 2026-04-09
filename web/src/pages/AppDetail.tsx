import { useEffect, useState, useCallback, useMemo } from "react";
import { api } from "@/lib/api";
import type { AppSummary, AppVersion, FolderSummary, RunRecord, SecretSummary } from "@/lib/types";
import { getLabelColor, SUGGESTED_LABELS } from "@/lib/label-colors";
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
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { ArrowLeft, Trash2, ChevronDown, ChevronRight, History, KeyRound, Share2, Copy, Check, Link, Clock, Webhook, RefreshCw, AlertTriangle, Plus, X, FolderOpen, GitBranch, RotateCcw, Rocket } from "lucide-react";

const HISTORY_TAB = "__history__";
const SECRETS_TAB = "__secrets__";
const SCHEDULE_TAB = "__schedule__";
const WEBHOOK_TAB = "__webhook__";
const VERSIONS_TAB = "__versions__";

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
  const [runEnvironment, setRunEnvironment] = useState<"production" | "staging">("production");
  const [promoting, setPromoting] = useState(false);

  const loadApp = useCallback(() => {
    api
      .getApp(appId)
      .then((data) => {
        setApp(data);
        const actionNames = Object.keys(data.manifest.actions);
        setActiveTab((prev) => {
          if (prev === HISTORY_TAB || prev === SECRETS_TAB || prev === SCHEDULE_TAB || prev === WEBHOOK_TAB || prev === VERSIONS_TAB) return prev;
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
      const env = runEnvironment !== "production" ? runEnvironment : undefined;
      const run = await api.runAction(appId, { action, inputs: values, environment: env });
      setCurrentRunByAction((prev) => ({ ...prev, [action]: run }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handlePromote() {
    if (!app?.staging_version) return;
    if (!confirm(`Promote v${app.staging_version} to production?`)) return;
    setPromoting(true);
    try {
      await api.promote(appId);
      setRunEnvironment("production");
      loadApp();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setPromoting(false);
    }
  }

  async function handleRefine(action: string, parentRunId: string, feedback: string) {
    try {
      // Load the parent run's original inputs to re-send them.
      const parentRun = currentRunByAction[action];
      const originalInputs = parentRun?.inputs ?? {};
      const run = await api.runAction(appId, {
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
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <Badge className="bg-emerald-600 text-white text-[10px]">
              Production: v{app.current_version ?? 1}
            </Badge>
            {app.staging_version && (
              <Badge className="bg-amber-500 text-white text-[10px]">
                Staging: v{app.staging_version}
              </Badge>
            )}
          </div>
          <LabelsEditor app={app} onUpdate={loadApp} />
          <FolderSelector app={app} onUpdate={loadApp} />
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
          {app.staging_version && (
            <Button
              size="sm"
              className={EMERALD_BUTTON_CLASS}
              onClick={handlePromote}
              disabled={promoting}
            >
              <Rocket className="size-3.5" />
              {promoting ? "Promoting..." : `Promote v${app.staging_version} to production`}
            </Button>
          )}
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
            <TabsTrigger value={WEBHOOK_TAB}>
              <Webhook className="size-3.5" />
              Webhooks
              {app.webhook_enabled === 1 && (
                <span className="ml-1 size-1.5 rounded-full bg-emerald-500 inline-block" />
              )}
            </TabsTrigger>
            <TabsTrigger value={SCHEDULE_TAB}>
              <Clock className="size-3.5" />
              Schedule
              {app.schedule_enabled === 1 && (
                <span className="ml-1 size-1.5 rounded-full bg-emerald-500 inline-block" />
              )}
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
            <TabsTrigger value={VERSIONS_TAB}>
              <GitBranch className="size-3.5" />
              Versions
              {(app.current_version ?? 1) > 1 && (
                <span className="ml-1 text-[10px] text-muted-foreground tabular-nums">
                  v{app.current_version}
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
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                          Inputs
                        </CardTitle>
                        {app.staging_version && (
                          <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
                            <button
                              type="button"
                              onClick={() => setRunEnvironment("production")}
                              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                                runEnvironment === "production"
                                  ? "bg-emerald-600 text-white"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              Production
                            </button>
                            <button
                              type="button"
                              onClick={() => setRunEnvironment("staging")}
                              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                                runEnvironment === "staging"
                                  ? "bg-amber-500 text-white"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              Staging
                            </button>
                          </div>
                        )}
                      </div>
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
                        feedbackEnabled={action.feedback === true}
                        onRefine={(parentRunId, feedback) => handleRefine(name, parentRunId, feedback)}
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

          <TabsContent value={WEBHOOK_TAB} className="pt-6">
            <WebhookSection app={app} onUpdate={loadApp} />
          </TabsContent>

          <TabsContent value={SCHEDULE_TAB} className="pt-6">
            <AppSchedule app={app} onUpdate={loadApp} />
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

          <TabsContent value={VERSIONS_TAB} className="pt-6">
            <AppVersions appId={appId} currentVersion={app.current_version ?? 1} stagingVersion={app.staging_version ?? null} onRollback={loadApp} />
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

function describeCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return expr;
  const [min, hour, dom, mon, dow] = parts;
  if (min === "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return "Every minute";
  }
  if (min.startsWith("*/") && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return `Every ${min.slice(2)} minutes`;
  }
  if (min !== "*" && hour !== "*" && dom === "*" && mon === "*" && dow === "*") {
    return `Daily at ${hour}:${min.padStart(2, "0")} UTC`;
  }
  if (min !== "*" && hour !== "*" && dom === "*" && mon === "*" && dow !== "*") {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `${days[Number(dow)] || dow} at ${hour}:${min.padStart(2, "0")} UTC`;
  }
  if (min !== "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return `Hourly at :${min.padStart(2, "0")}`;
  }
  return `Cron: ${expr}`;
}

function AppSchedule({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [cronExpr, setCronExpr] = useState(app.schedule || "");
  const [action, setAction] = useState(
    app.schedule_action || Object.keys(app.manifest.actions)[0] || "run",
  );
  const [inputsJson, setInputsJson] = useState(
    app.schedule_inputs ? JSON.stringify(app.schedule_inputs, null, 2) : "{}",
  );
  const [enabled, setEnabled] = useState(app.schedule_enabled === 1);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    setCronExpr(app.schedule || "");
    setAction(
      app.schedule_action || Object.keys(app.manifest.actions)[0] || "run",
    );
    setInputsJson(
      app.schedule_inputs ? JSON.stringify(app.schedule_inputs, null, 2) : "{}",
    );
    setEnabled(app.schedule_enabled === 1);
  }, [app.schedule, app.schedule_action, app.schedule_inputs, app.schedule_enabled, app.manifest.actions]);

  const actionNames = Object.keys(app.manifest.actions);

  async function handleSave() {
    setErr(null);
    setSuccess(false);

    if (!cronExpr.trim()) {
      setErr("Cron expression is required.");
      return;
    }

    let parsedInputs: Record<string, unknown> | null = null;
    if (inputsJson.trim() && inputsJson.trim() !== "{}") {
      try {
        parsedInputs = JSON.parse(inputsJson);
      } catch {
        setErr("Invalid JSON in default inputs.");
        return;
      }
    }

    setSaving(true);
    try {
      await api.setSchedule(app.id, cronExpr.trim(), action, parsedInputs, enabled);
      setSuccess(true);
      onUpdate();
      setTimeout(() => setSuccess(false), 2000);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    setSaving(true);
    setErr(null);
    try {
      await api.removeSchedule(app.id);
      onUpdate();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="mb-5">
        <h2
          className="text-xl font-semibold tracking-tight"
          style={{ color: "#161512" }}
        >
          Schedule
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Run an action automatically on a cron schedule. Times are in UTC.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Cron configuration</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Cron expression (5-field)</Label>
              <Input
                value={cronExpr}
                onChange={(e) => setCronExpr(e.target.value)}
                placeholder="0 7 * * *"
                className="font-mono"
              />
              {cronExpr.trim() && (
                <p className="text-xs text-muted-foreground">
                  {describeCron(cronExpr.trim())}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Action</Label>
              {actionNames.length === 1 ? (
                <p className="text-sm">
                  {app.manifest.actions[actionNames[0]].label}
                </p>
              ) : (
                <Select value={action} onValueChange={(v) => { if (v) setAction(v); }}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {actionNames.map((name) => (
                      <SelectItem key={name} value={name}>
                        {app.manifest.actions[name].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Default inputs (JSON)</Label>
              <Textarea
                value={inputsJson}
                onChange={(e) => setInputsJson(e.target.value)}
                placeholder="{}"
                className="font-mono text-xs min-h-20"
                rows={4}
              />
              <p className="text-xs text-muted-foreground">
                These inputs are passed to the action when the schedule triggers.
              </p>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="size-3.5 text-muted-foreground" />
                <span className="text-sm font-medium">Enabled</span>
              </div>
              <Switch
                checked={enabled}
                onCheckedChange={setEnabled}
                size="sm"
              />
            </div>

            {err && <p className="text-xs text-destructive">{err}</p>}
            {success && (
              <p className="text-xs text-emerald-600">Schedule saved.</p>
            )}

            <div className="flex items-center gap-2">
              <Button
                onClick={handleSave}
                disabled={saving || !cronExpr.trim()}
                className={EMERALD_BUTTON_CLASS}
              >
                {saving ? "Saving..." : "Save schedule"}
              </Button>
              {app.schedule && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleRemove}
                  disabled={saving}
                >
                  <Trash2 className="size-3.5" />
                  Remove
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {app.schedule && (
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
            Current schedule
          </p>
          <div className="space-y-1 text-sm">
            <div className="flex items-center gap-2">
              <StatusDot
                status={app.schedule_enabled === 1 ? "success" : "pending"}
                size="sm"
              />
              <span className="font-mono text-xs">{app.schedule}</span>
              <span className="text-xs text-muted-foreground">
                ({describeCron(app.schedule)})
              </span>
            </div>
            {app.schedule_action && (
              <p className="text-xs text-muted-foreground">
                Action: {app.manifest.actions[app.schedule_action]?.label ?? app.schedule_action}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function WebhookSection({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [newToken, setNewToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const isEnabled = app.webhook_enabled === 1;
  const baseUrl = window.location.origin;

  async function handleEnable() {
    setLoading(true);
    setErr(null);
    try {
      const result = await api.enableWebhook(app.id);
      setNewToken(result.token);
      onUpdate();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handleDisable() {
    if (!confirm("Disable webhook? The current token will be permanently invalidated.")) return;
    setLoading(true);
    setErr(null);
    try {
      await api.disableWebhook(app.id);
      setNewToken(null);
      onUpdate();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handleRegenerate() {
    if (!confirm("Regenerate token? The old token will stop working immediately.")) return;
    setLoading(true);
    setErr(null);
    try {
      const result = await api.enableWebhook(app.id);
      setNewToken(result.token);
      onUpdate();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function handleCopyToken() {
    if (!newToken) return;
    navigator.clipboard.writeText(newToken).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  function handleCopyUrl(url: string) {
    navigator.clipboard.writeText(url);
  }

  const firstAction = Object.keys(app.manifest.actions)[0] ?? "run";

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="mb-5">
        <h2
          className="text-xl font-semibold tracking-tight"
          style={{ color: "#161512" }}
        >
          Webhooks
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Enable a webhook to trigger this app from external services via HTTP POST.
        </p>
      </div>

      {err && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          {err}
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm">Webhook trigger</CardTitle>
            <Switch
              checked={isEnabled}
              onCheckedChange={() => (isEnabled ? handleDisable() : handleEnable())}
              disabled={loading}
              size="sm"
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isEnabled && !newToken && (
            <p className="text-xs text-muted-foreground">
              Enable the webhook to generate a trigger URL and authentication token.
            </p>
          )}

          {newToken && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-3.5 text-amber-600" />
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  Copy this token now. It will not be shown again.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  value={newToken}
                  readOnly
                  className="text-xs h-8 font-mono"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0 h-8 px-2"
                  onClick={handleCopyToken}
                >
                  {copied ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </Button>
              </div>
            </div>
          )}

          {isEnabled && (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Token prefix</Label>
                <p className="font-mono text-xs">
                  {app.webhook_token_prefix ?? ""}...
                </p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Trigger URL</Label>
                <div className="flex items-center gap-2">
                  <Input
                    value={`${baseUrl}/api/hooks/${app.id}/<token>`}
                    readOnly
                    className="text-xs h-8 font-mono"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 h-8 px-2"
                    onClick={() => handleCopyUrl(`${baseUrl}/api/hooks/${app.id}/<token>`)}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Schema URL</Label>
                <div className="flex items-center gap-2">
                  <Input
                    value={`${baseUrl}/api/hooks/${app.id}/<token>/schema`}
                    readOnly
                    className="text-xs h-8 font-mono"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 h-8 px-2"
                    onClick={() => handleCopyUrl(`${baseUrl}/api/hooks/${app.id}/<token>/schema`)}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Example</Label>
                <pre className="rounded-md bg-muted/50 p-3 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all">
{`curl -X POST ${baseUrl}/api/hooks/${app.id}/<token> \\
  -H "Content-Type: application/json" \\
  -d '{"action": "${firstAction}", "inputs": {}}'`}
                </pre>
                <p className="text-[10px] text-muted-foreground">
                  Add <code className="font-mono">?wait=30</code> to poll for the result synchronously (max 30s).
                </p>
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={handleRegenerate}
                disabled={loading}
              >
                <RefreshCw className="size-3.5" />
                Regenerate token
              </Button>
            </>
          )}
        </CardContent>
      </Card>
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
        const isFeedbackRun = !!run.parent_run_id;
        return (
          <div
            key={run.id}
            className="border-b border-border last:border-b-0"
          >
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : run.id)}
              className={`w-full text-left flex items-center gap-3 py-2 text-sm transition-colors hover:bg-muted/50 ${isFeedbackRun ? "pl-8 pr-3" : "px-3"}`}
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
              {isFeedbackRun && (
                <Badge variant="secondary" className="text-[10px] gap-1">
                  <RefreshCw className="size-2.5" />
                  Refined
                </Badge>
              )}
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
  const inputEntries = run.inputs
    ? Object.entries(run.inputs).filter(
        ([key]) => key !== "_previous_output" && key !== "_feedback",
      )
    : [];

  return (
    <div className="border-t border-border bg-muted/20 px-4 py-4 space-y-4">
      {run.parent_run_id && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <RefreshCw className="size-3" />
          <span>
            Refined from run{" "}
            <code className="font-mono">
              {run.parent_run_id.slice(0, 12)}
            </code>
          </span>
        </div>
      )}
      {run.feedback && (
        <div className="rounded-md bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/50 dark:border-emerald-800/30 p-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-1">
            Feedback
          </p>
          <p className="text-xs text-foreground">{run.feedback}</p>
        </div>
      )}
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

function LabelsEditor({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [showInput, setShowInput] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const labels = app.labels ?? [];

  const suggestions = useMemo(() => {
    const current = new Set(labels);
    const all = new Set<string>([...SUGGESTED_LABELS]);
    return Array.from(all).filter((l) => !current.has(l));
  }, [labels]);

  const filteredSuggestions = useMemo(() => {
    const q = inputValue.trim().toLowerCase();
    if (!q) return suggestions.slice(0, 8);
    return suggestions.filter((s) => s.includes(q)).slice(0, 8);
  }, [inputValue, suggestions]);

  async function addLabel(label: string) {
    const trimmed = label.trim().toLowerCase();
    if (!trimmed || labels.includes(trimmed)) return;
    await api.updateApp(app.id, { labels: [...labels, trimmed] });
    setInputValue("");
    setShowInput(false);
    onUpdate();
  }

  async function removeLabel(label: string) {
    await api.updateApp(app.id, { labels: labels.filter((l) => l !== label) });
    onUpdate();
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {labels.map((label) => {
        const colors = getLabelColor(label);
        return (
          <span
            key={label}
            className={`inline-flex items-center gap-1 h-5 pl-2 pr-1 rounded-full text-[11px] font-medium ${colors.bg} ${colors.text}`}
          >
            {label}
            <button
              type="button"
              onClick={() => removeLabel(label)}
              className="inline-flex items-center justify-center size-3.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
            >
              <X className="size-2.5" />
            </button>
          </span>
        );
      })}
      {showInput ? (
        <div className="relative">
          <Input
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Add label..."
            className="h-6 text-xs w-32 px-2"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && inputValue.trim()) {
                addLabel(inputValue);
              }
              if (e.key === "Escape") {
                setShowInput(false);
                setInputValue("");
              }
            }}
            onBlur={() => {
              setTimeout(() => { setShowInput(false); setInputValue(""); }, 150);
            }}
          />
          {filteredSuggestions.length > 0 && (
            <div className="absolute top-full left-0 mt-1 z-20 w-40 rounded-md border border-border bg-popover py-1 shadow-md">
              {filteredSuggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onMouseDown={(e) => { e.preventDefault(); addLabel(s); }}
                  className="w-full text-left px-2 py-1 text-xs hover:bg-muted transition-colors"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowInput(true)}
          className="inline-flex items-center justify-center size-5 rounded-full border border-dashed border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title="Add label"
        >
          <Plus className="size-3" />
        </button>
      )}
    </div>
  );
}

function FolderSelector({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [folders, setFolders] = useState<FolderSummary[]>([]);

  useEffect(() => {
    api.listFolders().then(setFolders).catch(() => {});
  }, []);

  async function handleChange(folderId: string | null) {
    const value = !folderId || folderId === "__none__" ? null : folderId;
    await api.updateApp(app.id, { folder_id: value });
    onUpdate();
  }

  if (folders.length === 0) return null;

  return (
    <div className="mt-2 flex items-center gap-2">
      <FolderOpen className="size-3.5 text-muted-foreground" />
      <Select
        value={app.folder_id ?? "__none__"}
        onValueChange={handleChange}
      >
        <SelectTrigger className="h-7 text-xs w-auto min-w-[120px]">
          <SelectValue placeholder="No folder" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">No folder</SelectItem>
          {folders.map((f) => (
            <SelectItem key={f.id} value={f.id}>
              {f.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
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



function AppVersions({
  appId,
  currentVersion,
  stagingVersion,
  onRollback,
}: {
  appId: string;
  currentVersion: number;
  stagingVersion: number | null;
  onRollback: () => void;
}) {
  const [versions, setVersions] = useState<AppVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [rolling, setRolling] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    api
      .listVersions(appId)
      .then((v) => {
        setVersions(v);
        setLoading(false);
      })
      .catch((e: Error) => {
        setErr(e.message);
        setLoading(false);
      });
  }, [appId]);

  useEffect(load, [load]);

  async function handleRollback(version: number) {
    if (
      !confirm(
        `This will switch the app to version ${version}. Existing runs are preserved.`,
      )
    )
      return;
    setRolling(version);
    setErr(null);
    try {
      await api.rollback(appId, version);
      onRollback();
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRolling(null);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="mb-5">
        <h2
          className="text-xl font-semibold tracking-tight"
          style={{ color: "#161512" }}
        >
          Versions
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Each deploy creates an immutable version. Rollback to any previous
          version without rebuilding.
        </p>
      </div>

      {err && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          {err}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading versions...</div>
      ) : versions.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            No version history. This app was deployed before versioning was
            enabled.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-card overflow-hidden">
          {versions.map((v) => {
            const isProduction = v.version === currentVersion;
            const isStaging = v.version === stagingVersion;
            return (
              <div
                key={v.id}
                className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border last:border-b-0"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-sm font-medium tabular-nums shrink-0">
                    v{v.version}
                  </span>
                  {isProduction && (
                    <Badge className="bg-emerald-600 text-white text-[10px] shrink-0">
                      Production
                    </Badge>
                  )}
                  {isStaging && (
                    <Badge className="bg-amber-500 text-white text-[10px] shrink-0">
                      Staging
                    </Badge>
                  )}
                  {!isProduction && !isStaging && (
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      Historical
                    </Badge>
                  )}
                  {v.change_note && (
                    <span className="text-sm text-muted-foreground truncate">
                      {v.change_note}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs text-muted-foreground font-mono">
                    {v.docker_image.split(":").pop()}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {new Date(v.created_at).toLocaleString()}
                  </span>
                  {!isProduction && !isStaging && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={rolling !== null}
                      onClick={() => handleRollback(v.version)}
                    >
                      <RotateCcw className="size-3 mr-1" />
                      {rolling === v.version ? "Rolling back..." : "Rollback"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
