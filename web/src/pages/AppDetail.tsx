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
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowLeft, Trash2, ChevronDown, ChevronRight, KeyRound, Share2, Copy, Check, Link, Clock, Webhook, RefreshCw, AlertTriangle, Plus, X, FolderOpen, GitBranch, RotateCcw, Rocket, Settings, Code, Blocks, MoreHorizontal, Tag } from "lucide-react";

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
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const [currentRunByAction, setCurrentRunByAction] = useState<
    Record<string, RunRecord>
  >({});
  const [history, setHistory] = useState<RunRecord[]>([]);
  const [runEnvironment, setRunEnvironment] = useState<"production" | "staging">("production");
  const [promoting, setPromoting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"secrets" | "webhooks" | "versions">("secrets");
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  const loadApp = useCallback(() => {
    api
      .getApp(appId)
      .then((data) => {
        setApp(data);
        setSelectedAction((prev) => {
          const actionNames = Object.keys(data.manifest.actions);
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

  // Recent history: last 5 runs (hooks must be unconditional)
  const recentRuns = useMemo(() => {
    return [...history]
      .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime())
      .slice(0, 5);
  }, [history]);

  // Early returns AFTER all hooks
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
  const currentAction = selectedAction && app.manifest.actions[selectedAction]
    ? selectedAction
    : actionNames[0] ?? null;
  const actionSpec = currentAction ? app.manifest.actions[currentAction] : null;
  const currentRun = currentAction ? (currentRunByAction[currentAction] ?? null) : null;
  const isRunning = currentRun?.status === "pending" || currentRun?.status === "running";

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* --- Header: 3 lines max (back link, title+description, meta) then action pills + Run/Schedule --- */}
      <div>
        {/* Line 1: Back link (and overflow menu on the right, no visible Promote) */}
        <div className="flex items-center justify-between gap-2">
          <a
            href="#/"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3" />
            Back
          </a>
          <AppOverflowMenu
            app={app}
            onUpdate={loadApp}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenApi={() => setApiModalOpen(true)}
            onOpenMcp={() => setMcpModalOpen(true)}
            onPromote={app.staging_version ? handlePromote : undefined}
            promoting={promoting}
            onDelete={handleDelete}
          />
        </div>

        {/* Line 2: title + status dot + version (inline) then separator + description (inline on sm+) */}
        <div className="mt-2 flex flex-col sm:flex-row sm:items-baseline sm:gap-3 min-w-0">
          <h1 className="text-xl sm:text-[20px] font-semibold tracking-tight flex items-center gap-2 shrink-0 min-w-0">
            <span className="truncate">{app.name}</span>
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
            <span className="text-sm font-normal text-muted-foreground tabular-nums">
              v{app.current_version ?? 1}
              {app.staging_version && (
                <span className="text-amber-600">
                  {" \u2192 "}staging v{app.staging_version}
                </span>
              )}
            </span>
          </h1>
          {app.description && (
            <p className="text-sm text-muted-foreground truncate mt-0.5 sm:mt-0 min-w-0">
              {app.description}
            </p>
          )}
        </div>

        {/* Line 3: muted meta line (labels + folder). Click to edit inline. */}
        <AppMetaSummary app={app} onUpdate={loadApp} />
      </div>

      {/* --- Action bar: action pills on the left, Run/Schedule on the right --- */}
      {actionNames.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap justify-between">
          <div className="flex items-center gap-2 flex-wrap">
            {actionNames.map((name) => {
              const isActive = name === currentAction;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => setSelectedAction(name)}
                  className={`inline-flex items-center gap-1.5 h-9 px-4 rounded-full text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
                  }`}
                >
                  {app.manifest.actions[name].label}
                </button>
              );
            })}
          </div>
          {/* Schedule is a primary action, not buried in Settings.
              Emerald for enabled, outline for not. */}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setScheduleOpen(true)}
            className={`h-9 ${app.schedule_enabled === 1 ? "border-emerald-600/40 text-emerald-700 hover:text-emerald-800" : ""}`}
            title={
              app.schedule
                ? `Schedule: ${app.schedule}${app.schedule_enabled === 1 ? "" : " (paused)"}`
                : "Schedule this app to run automatically"
            }
          >
            <Clock className="size-3.5" />
            <span className="hidden sm:inline">Schedule</span>
          </Button>
        </div>
      )}

      {/* --- Main content: Input / Output split --- */}
      {currentAction && actionSpec && (
        <>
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
                  inputs={actionSpec.inputs}
                  isRunning={isRunning}
                  submitLabel={actionSpec.label}
                  submitClassName={EMERALD_BUTTON_CLASS}
                  onSubmit={(values) => handleRun(currentAction, values)}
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
                  outputSchema={actionSpec.outputs}
                  appId={appId}
                  feedbackEnabled={actionSpec.feedback === true}
                  onRefine={(parentRunId, feedback) => handleRefine(currentAction, parentRunId, feedback)}
                />
              </CardContent>
            </Card>
          </div>

          {/* --- Recent runs --- */}
          <RecentRuns runs={recentRuns} app={app} allRunsCount={history.length} />
        </>
      )}

      {/* --- Settings dialog (3 tabs: Secrets, Webhooks, Versions) --- */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
          </DialogHeader>
          <div className="flex gap-1 border-b border-border pb-2 mb-4 flex-wrap">
            {(["secrets", "webhooks", "versions"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setSettingsTab(tab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  settingsTab === tab
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                {tab === "secrets" && <KeyRound className="size-3.5" />}
                {tab === "webhooks" && <Webhook className="size-3.5" />}
                {tab === "versions" && <GitBranch className="size-3.5" />}
                {tab.charAt(0).toUpperCase() + tab.slice(1)}
                {tab === "webhooks" && app.webhook_enabled === 1 && (
                  <span className="size-1.5 rounded-full bg-emerald-500 inline-block" />
                )}
              </button>
            ))}
          </div>
          {settingsTab === "secrets" && (
            <AppSecrets appId={appId} secretsNeeded={app.manifest.secrets_needed} />
          )}
          {settingsTab === "webhooks" && (
            <WebhookSection app={app} onUpdate={loadApp} />
          )}
          {settingsTab === "versions" && (
            <AppVersions appId={appId} currentVersion={app.current_version ?? 1} stagingVersion={app.staging_version ?? null} onRollback={loadApp} />
          )}
        </DialogContent>
      </Dialog>

      {/* --- Schedule dialog (surfaced from Settings as a primary action) --- */}
      <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Schedule this app</DialogTitle>
          </DialogHeader>
          <AppSchedule app={app} onUpdate={loadApp} />
        </DialogContent>
      </Dialog>

      {/* --- API modal --- */}
      <ApiModal
        open={apiModalOpen}
        onOpenChange={setApiModalOpen}
        app={app}
      />

      {/* --- MCP modal --- */}
      <McpModal
        open={mcpModalOpen}
        onOpenChange={setMcpModalOpen}
        app={app}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Recent runs section (always visible at bottom)
// ---------------------------------------------------------------------------

function RecentRuns({
  runs,
  app,
  allRunsCount,
}: {
  runs: RunRecord[];
  app: AppSummary;
  allRunsCount: number;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  // Section is COLLAPSED by default. Click the header to reveal the list.
  const [open, setOpen] = useState(false);

  if (runs.length === 0) {
    // Render nothing when there are no runs. Empty state used to show a big
    // "No runs yet" box that added visual weight without being useful.
    return null;
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
        aria-expanded={open}
      >
        {open ? (
          <ChevronDown className="size-3.5" />
        ) : (
          <ChevronRight className="size-3.5" />
        )}
        <span>
          Recent runs ({allRunsCount})
        </span>
      </button>
      {!open ? null : (
      <div className="mt-3 rounded-lg border border-border bg-card overflow-hidden">
        {runs.map((run) => {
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
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// API documentation modal
// ---------------------------------------------------------------------------

function ApiModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  app: AppSummary;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const baseUrl = window.location.origin;
  const actionNames = Object.keys(app.manifest.actions);

  function copyText(id: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(id);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  const webhookEnabled = app.webhook_enabled === 1;
  const webhookPrefix = app.webhook_token_prefix ?? "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>REST API</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground mb-4">
          Trigger this app programmatically via HTTP POST.
        </p>
        {!webhookEnabled && (
          <div className="mb-4 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800">
            Enable a webhook in <span className="font-medium">Settings &rarr; Webhooks</span> to
            get a trigger URL for programmatic access without session cookies.
            Until then, the examples below require an active browser session.
          </div>
        )}
        <div className="space-y-6">
          {actionNames.map((actionName) => {
            const action = app.manifest.actions[actionName];
            const inputPlaceholders: Record<string, string> = {};
            for (const inp of action.inputs) {
              inputPlaceholders[inp.name] = inp.type === "url"
                ? "https://example.com"
                : inp.type === "number"
                  ? "0"
                  : `your ${inp.label.toLowerCase()}`;
            }
            const curlBody = JSON.stringify({
              action: actionName,
              inputs: inputPlaceholders,
            }, null, 2);

            // Preferred: webhook-token-based trigger (no session cookie).
            const webhookTokenHint = webhookPrefix
              ? `${webhookPrefix}...`
              : "<your-webhook-token>";
            const webhookCurl = `curl -X POST ${baseUrl}/api/hooks/${app.id}/${webhookTokenHint} \\
  -H "Content-Type: application/json" \\
  -d '${curlBody}'`;

            // Fallback: browser session (works without enabling a webhook, but fragile).
            const sessionCurl = `curl -X POST ${baseUrl}/api/apps/${app.id}/run \\
  -H "Content-Type: application/json" \\
  -H "Cookie: session=<your-session>" \\
  -d '${curlBody}'`;

            const primaryCurl = webhookEnabled ? webhookCurl : sessionCurl;
            const primaryLabel = webhookEnabled
              ? "Webhook (token-based, recommended)"
              : "Browser-authenticated (requires active session)";
            const copyIdPrimary = `${actionName}-primary`;
            const copyIdFallback = `${actionName}-fallback`;

            return (
              <div key={actionName}>
                <h3 className="text-sm font-semibold mb-2">{action.label}</h3>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1.5 font-medium">
                  {primaryLabel}
                </p>
                <div className="relative">
                  <pre className="rounded-lg bg-muted/50 p-3 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all">
                    {primaryCurl}
                  </pre>
                  <button
                    type="button"
                    onClick={() => copyText(copyIdPrimary, primaryCurl)}
                    className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-background/80 backdrop-blur-sm border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {copied === copyIdPrimary ? (
                      <><Check className="size-3" /> Copied</>
                    ) : (
                      <><Copy className="size-3" /> Copy</>
                    )}
                  </button>
                </div>
                {webhookEnabled && (
                  <>
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground mt-3 mb-1.5 font-medium">
                      Browser-authenticated (requires active session)
                    </p>
                    <div className="relative">
                      <pre className="rounded-lg bg-muted/50 p-3 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all">
                        {sessionCurl}
                      </pre>
                      <button
                        type="button"
                        onClick={() => copyText(copyIdFallback, sessionCurl)}
                        className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-background/80 backdrop-blur-sm border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {copied === copyIdFallback ? (
                          <><Check className="size-3" /> Copied</>
                        ) : (
                          <><Copy className="size-3" /> Copy</>
                        )}
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}

          {webhookEnabled && (
            <p className="text-xs text-muted-foreground">
              Add <code className="font-mono">?wait=30</code> to the webhook URL
              to poll synchronously (max 30s).
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// MCP documentation modal
// ---------------------------------------------------------------------------

function McpModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  app: AppSummary;
}) {
  const [copied, setCopied] = useState(false);
  const baseUrl = window.location.origin;
  const actionNames = Object.keys(app.manifest.actions);

  const mcpConfig = JSON.stringify({
    mcpServers: {
      floom: {
        url: `${baseUrl}/mcp`,
      },
    },
  }, null, 2);

  function handleCopy() {
    navigator.clipboard.writeText(mcpConfig).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>MCP Integration</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground mb-4">
          Connect this server to Claude Desktop or any MCP-compatible client.
        </p>

        <div className="space-y-4">
          <div>
            <h3 className="text-sm font-semibold mb-2">Claude Desktop config</h3>
            <p className="text-xs text-muted-foreground mb-2">
              Add to <code className="font-mono">claude_desktop_config.json</code>:
            </p>
            <div className="relative">
              <pre className="rounded-lg bg-muted/50 p-3 text-xs font-mono overflow-x-auto whitespace-pre">
                {mcpConfig}
              </pre>
              <button
                type="button"
                onClick={handleCopy}
                className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-background/80 backdrop-blur-sm border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {copied ? (
                  <><Check className="size-3" /> Copied</>
                ) : (
                  <><Copy className="size-3" /> Copy</>
                )}
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold mb-2">Available tools</h3>
            <p className="text-xs text-muted-foreground mb-2">
              This app exposes {actionNames.length} tool{actionNames.length !== 1 ? "s" : ""} via MCP:
            </p>
            <div className="space-y-2">
              {actionNames.map((name) => {
                const action = app.manifest.actions[name];
                return (
                  <div key={name} className="rounded-md border border-border p-2.5">
                    <p className="text-xs font-mono font-medium">
                      floom_run({name})
                    </p>
                    {action.description && (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {action.description}
                      </p>
                    )}
                    {action.inputs.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {action.inputs.map((inp) => (
                          <Badge key={inp.name} variant="outline" className="text-[10px] font-mono">
                            {inp.name}: {inp.type}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Secrets settings panel
// ---------------------------------------------------------------------------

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

  const appSecretNames = new Set(appSecrets.map((s) => s.name));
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
    <div className="space-y-6">
      <div className="mb-3">
        <h2
          className="text-lg font-semibold tracking-tight"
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

// ---------------------------------------------------------------------------
// Schedule (visual frequency picker)
// ---------------------------------------------------------------------------

type FrequencyPreset = "hourly" | "daily" | "weekly" | "monthly" | "custom";

function cronToPreset(expr: string): { preset: FrequencyPreset; minute: string; hour: string; dow: string; dom: string } {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return { preset: "custom", minute: "0", hour: "7", dow: "1", dom: "1" };
  const [min, hour, dom, mon, dow] = parts;

  // Hourly: N * * * *
  if (hour === "*" && dom === "*" && mon === "*" && dow === "*" && min !== "*") {
    return { preset: "hourly", minute: min, hour: "7", dow: "1", dom: "1" };
  }
  // Daily: N H * * *
  if (dom === "*" && mon === "*" && dow === "*" && min !== "*" && hour !== "*") {
    return { preset: "daily", minute: min, hour, dow: "1", dom: "1" };
  }
  // Weekly: N H * * D
  if (dom === "*" && mon === "*" && dow !== "*" && min !== "*" && hour !== "*") {
    return { preset: "weekly", minute: min, hour, dow, dom: "1" };
  }
  // Monthly: N H D * *
  if (mon === "*" && dow === "*" && dom !== "*" && min !== "*" && hour !== "*") {
    return { preset: "monthly", minute: min, hour, dow: "1", dom };
  }
  return { preset: "custom", minute: min === "*" ? "0" : min, hour: hour === "*" ? "7" : hour, dow: dow === "*" ? "1" : dow, dom: dom === "*" ? "1" : dom };
}

function presetToCron(preset: FrequencyPreset, minute: string, hour: string, dow: string, dom: string): string {
  switch (preset) {
    case "hourly": return `${minute} * * * *`;
    case "daily": return `${minute} ${hour} * * *`;
    case "weekly": return `${minute} ${hour} * * ${dow}`;
    case "monthly": return `${minute} ${hour} ${dom} * *`;
    case "custom": return "";
  }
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
  if (min !== "*" && hour !== "*" && dom !== "*" && mon === "*" && dow === "*") {
    return `Monthly on day ${dom} at ${hour}:${min.padStart(2, "0")} UTC`;
  }
  return `Cron: ${expr}`;
}

const DOW_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function AppSchedule({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const initialParsed = useMemo(() => {
    if (!app.schedule) return { preset: "daily" as FrequencyPreset, minute: "0", hour: "7", dow: "1", dom: "1" };
    return cronToPreset(app.schedule);
  }, [app.schedule]);

  const [preset, setPreset] = useState<FrequencyPreset>(initialParsed.preset);
  const [minute, setMinute] = useState(initialParsed.minute);
  const [hour, setHour] = useState(initialParsed.hour);
  const [dow, setDow] = useState(initialParsed.dow);
  const [dom, setDom] = useState(initialParsed.dom);
  const [customCron, setCustomCron] = useState(app.schedule || "");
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
    const parsed = app.schedule ? cronToPreset(app.schedule) : { preset: "daily" as FrequencyPreset, minute: "0", hour: "7", dow: "1", dom: "1" };
    setPreset(parsed.preset);
    setMinute(parsed.minute);
    setHour(parsed.hour);
    setDow(parsed.dow);
    setDom(parsed.dom);
    setCustomCron(app.schedule || "");
    setAction(
      app.schedule_action || Object.keys(app.manifest.actions)[0] || "run",
    );
    setInputsJson(
      app.schedule_inputs ? JSON.stringify(app.schedule_inputs, null, 2) : "{}",
    );
    setEnabled(app.schedule_enabled === 1);
  }, [app.schedule, app.schedule_action, app.schedule_inputs, app.schedule_enabled, app.manifest.actions]);

  const cronExpr = preset === "custom" ? customCron : presetToCron(preset, minute, hour, dow, dom);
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
    <div className="space-y-6">
      <div className="mb-3">
        <h2
          className="text-lg font-semibold tracking-tight"
          style={{ color: "#161512" }}
        >
          Schedule
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Run an action automatically on a schedule. Times are in UTC.
        </p>
      </div>

      <Card>
        <CardContent className="pt-4">
          <div className="space-y-4">
            {/* Frequency picker */}
            <div className="space-y-1.5">
              <Label>Frequency</Label>
              <Select value={preset} onValueChange={(v) => { if (v) setPreset(v as FrequencyPreset); }}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="hourly">Every hour</SelectItem>
                  <SelectItem value="daily">Every day</SelectItem>
                  <SelectItem value="weekly">Every week</SelectItem>
                  <SelectItem value="monthly">Every month</SelectItem>
                  <SelectItem value="custom">Custom (cron)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Hourly: minute picker */}
            {preset === "hourly" && (
              <div className="space-y-1.5">
                <Label>At minute</Label>
                <Select value={minute} onValueChange={(v) => { if (v) setMinute(v); }}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 60 }, (_, i) => (
                      <SelectItem key={i} value={String(i)}>:{String(i).padStart(2, "0")}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Daily: hour + minute */}
            {preset === "daily" && (
              <div className="flex items-end gap-3">
                <div className="space-y-1.5">
                  <Label>Hour (UTC)</Label>
                  <Select value={hour} onValueChange={(v) => { if (v) setHour(v); }}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, i) => (
                        <SelectItem key={i} value={String(i)}>{String(i).padStart(2, "0")}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Minute</Label>
                  <Select value={minute} onValueChange={(v) => { if (v) setMinute(v); }}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                        <SelectItem key={m} value={String(m)}>:{String(m).padStart(2, "0")}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {/* Weekly: day of week + hour + minute */}
            {preset === "weekly" && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label>Day of week</Label>
                  <div className="flex gap-1">
                    {DOW_LABELS.map((label, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setDow(String(i))}
                        className={`h-8 w-10 rounded-md text-xs font-medium transition-colors ${
                          dow === String(i)
                            ? "bg-emerald-600 text-white"
                            : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-end gap-3">
                  <div className="space-y-1.5">
                    <Label>Hour (UTC)</Label>
                    <Select value={hour} onValueChange={(v) => { if (v) setHour(v); }}>
                      <SelectTrigger className="w-24">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 24 }, (_, i) => (
                          <SelectItem key={i} value={String(i)}>{String(i).padStart(2, "0")}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Minute</Label>
                    <Select value={minute} onValueChange={(v) => { if (v) setMinute(v); }}>
                      <SelectTrigger className="w-24">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                          <SelectItem key={m} value={String(m)}>:{String(m).padStart(2, "0")}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            )}

            {/* Monthly: day of month + hour + minute */}
            {preset === "monthly" && (
              <div className="flex items-end gap-3 flex-wrap">
                <div className="space-y-1.5">
                  <Label>Day of month</Label>
                  <Select value={dom} onValueChange={(v) => { if (v) setDom(v); }}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 31 }, (_, i) => (
                        <SelectItem key={i + 1} value={String(i + 1)}>{i + 1}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Hour (UTC)</Label>
                  <Select value={hour} onValueChange={(v) => { if (v) setHour(v); }}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, i) => (
                        <SelectItem key={i} value={String(i)}>{String(i).padStart(2, "0")}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Minute</Label>
                  <Select value={minute} onValueChange={(v) => { if (v) setMinute(v); }}>
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                        <SelectItem key={m} value={String(m)}>:{String(m).padStart(2, "0")}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {/* Custom cron */}
            {preset === "custom" && (
              <div className="space-y-1.5">
                <Label>Cron expression (5-field)</Label>
                <Input
                  value={customCron}
                  onChange={(e) => setCustomCron(e.target.value)}
                  placeholder="0 7 * * *"
                  className="font-mono"
                />
              </div>
            )}

            {/* Human-readable preview */}
            {cronExpr.trim() && (
              <div className="rounded-md bg-muted/50 px-3 py-2">
                <p className="text-sm text-foreground font-medium">
                  {describeCron(cronExpr.trim())}
                </p>
                <p className="text-xs text-muted-foreground font-mono mt-0.5">
                  {cronExpr.trim()}
                </p>
              </div>
            )}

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

// ---------------------------------------------------------------------------
// Webhook settings panel
// ---------------------------------------------------------------------------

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
    <div className="space-y-6">
      <div className="mb-3">
        <h2
          className="text-lg font-semibold tracking-tight"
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

// ---------------------------------------------------------------------------
// Run detail (expanded history row)
// ---------------------------------------------------------------------------

function RunDetail({ run, app }: { run: RunRecord; app: AppSummary }) {
  const actionSpec = app.manifest.actions[run.action];
  const inputEntries = run.inputs
    ? Object.entries(run.inputs).filter(
        ([key]) => key !== "_previous_output" && key !== "_feedback" && key !== "_knowledge",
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

// ---------------------------------------------------------------------------
// Labels editor
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Collapsed metadata summary: labels + folder as one muted line.
// Click to expand into LabelsEditor + FolderSelector for inline editing.
// When there's nothing to show yet, renders a tiny "Add labels or folder" link.
// ---------------------------------------------------------------------------

function AppMetaSummary({
  app,
  onUpdate,
}: {
  app: AppSummary;
  onUpdate: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const labels = app.labels ?? [];

  useEffect(() => {
    api.listFolders().then(setFolders).catch(() => {});
  }, []);

  const folderName = app.folder_id
    ? folders.find((f) => f.id === app.folder_id)?.name ?? null
    : null;

  const summaryParts: string[] = [];
  if (labels.length > 0) summaryParts.push(labels.join(" · "));
  if (folderName) summaryParts.push(folderName);

  if (editing) {
    return (
      <div className="mt-2">
        <LabelsEditor app={app} onUpdate={onUpdate} />
        <FolderSelector app={app} onUpdate={onUpdate} />
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="mt-2 text-xs text-muted-foreground hover:text-foreground"
        >
          Done
        </button>
      </div>
    );
  }

  if (summaryParts.length === 0) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="mt-1.5 text-xs text-muted-foreground/60 hover:text-foreground transition-colors"
      >
        + labels or folder
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="mt-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5"
      title="Edit labels and folder"
    >
      {folderName && <FolderOpen className="size-3" />}
      <span>{summaryParts.join(" · ")}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Overflow menu: consolidates Share, Settings, API, MCP, Edit labels, Move to folder, Delete.
// Replaces the previous cluster of 7 top-right buttons with one [...] dropdown.
// ---------------------------------------------------------------------------

function AppOverflowMenu({
  app,
  onUpdate,
  onOpenSettings,
  onOpenApi,
  onOpenMcp,
  onPromote,
  promoting,
  onDelete,
}: {
  app: AppSummary;
  onUpdate: () => void;
  onOpenSettings: () => void;
  onOpenApi: () => void;
  onOpenMcp: () => void;
  onPromote?: () => void;
  promoting?: boolean;
  onDelete: () => void;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const isPublic = app.public_access === 1;
  const publicUrl = app.published_slug
    ? `${window.location.origin}/#/p/${app.published_slug}`
    : null;
  const [copied, setCopied] = useState(false);
  const [toggling, setToggling] = useState(false);

  async function handleTogglePublic() {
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

  const itemClass =
    "w-full text-left flex items-center gap-2 px-2 py-1.5 text-sm rounded-md transition-colors hover:bg-muted";
  const dangerItemClass =
    "w-full text-left flex items-center gap-2 px-2 py-1.5 text-sm rounded-md transition-colors text-destructive hover:bg-destructive/10";

  return (
    <>
      <Popover>
        <PopoverTrigger
          render={
            <Button variant="outline" size="sm" aria-label="More actions" title="More">
              <MoreHorizontal className="size-3.5" />
            </Button>
          }
        />
        <PopoverContent align="end" className="w-56 p-1" showCloseButton={false}>
          {/* Share sub-panel: clicking "Share" opens an inline sub-view inside the menu. */}
          {shareOpen ? (
            <div className="space-y-3 p-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Link className="size-3.5 text-muted-foreground" />
                  <span className="text-sm font-medium">Public access</span>
                </div>
                <Switch
                  checked={isPublic}
                  onCheckedChange={handleTogglePublic}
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
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  </Button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setShareOpen(false)}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Back
              </button>
            </div>
          ) : (
            <>
              <button type="button" className={itemClass} onClick={() => setShareOpen(true)}>
                <Share2 className="size-3.5 text-muted-foreground" />
                <span>Share</span>
              </button>
              <PopoverClose
                render={
                  <button type="button" className={itemClass} onClick={onOpenSettings}>
                    <Settings className="size-3.5 text-muted-foreground" />
                    <span>Settings</span>
                  </button>
                }
              />
              <PopoverClose
                render={
                  <button type="button" className={itemClass} onClick={onOpenApi}>
                    <Code className="size-3.5 text-muted-foreground" />
                    <span>API</span>
                  </button>
                }
              />
              <PopoverClose
                render={
                  <button type="button" className={itemClass} onClick={onOpenMcp}>
                    <Blocks className="size-3.5 text-muted-foreground" />
                    <span>MCP</span>
                  </button>
                }
              />
              <PopoverClose
                render={
                  <button type="button" className={itemClass} onClick={() => setEditMetaOpen(true)}>
                    <Tag className="size-3.5 text-muted-foreground" />
                    <span>Edit labels &amp; folder</span>
                  </button>
                }
              />
              {onPromote && (
                <PopoverClose
                  render={
                    <button type="button" className={itemClass} onClick={onPromote} disabled={promoting}>
                      <Rocket className="size-3.5 text-muted-foreground" />
                      <span>{promoting ? "Promoting..." : `Promote staging to production`}</span>
                    </button>
                  }
                />
              )}
              <div className="my-1 h-px bg-border" />
              <PopoverClose
                render={
                  <button type="button" className={dangerItemClass} onClick={onDelete}>
                    <Trash2 className="size-3.5" />
                    <span>Delete</span>
                  </button>
                }
              />
            </>
          )}
        </PopoverContent>
      </Popover>

      {/* Secondary dialog used when user picks "Edit labels & folder" from the overflow menu.
          Reuses the existing LabelsEditor + FolderSelector so we keep behavior identical. */}
      <Dialog open={editMetaOpen} onOpenChange={setEditMetaOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Labels &amp; folder</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Labels
              </p>
              <LabelsEditor app={app} onUpdate={onUpdate} />
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Folder
              </p>
              <FolderSelector app={app} onUpdate={onUpdate} />
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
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

// ---------------------------------------------------------------------------
// Folder selector
// ---------------------------------------------------------------------------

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

  // Resolve the current folder_id to a display name. If the id exists but no
  // folder matches (stale reference), show "Unknown folder" instead of the raw id.
  const currentName = app.folder_id
    ? folders.find((f) => f.id === app.folder_id)?.name ?? "Unknown folder"
    : "No folder";

  return (
    <div className="mt-2 flex items-center gap-2">
      <FolderOpen className="size-3.5 text-muted-foreground" />
      <Select
        value={app.folder_id ?? "__none__"}
        onValueChange={handleChange}
      >
        <SelectTrigger className="h-7 text-xs w-auto min-w-[120px]">
          <span className="text-xs">{currentName}</span>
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
  if (value === null || value === undefined) return "\u2014";
  if (typeof value === "string") {
    return value.length > 200 ? `${value.slice(0, 200)}\u2026` : value;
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
    return json.length > 200 ? `${json.slice(0, 200)}\u2026` : json;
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
    <div className="space-y-6">
      <div className="mb-3">
        <h2
          className="text-lg font-semibold tracking-tight"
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
