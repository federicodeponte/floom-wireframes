import { useEffect, useState, useCallback } from "react";
import { publicApi } from "@/lib/api";
import type { RunRecord, ActionSpec, HubEntry } from "@/lib/types";
import { RunForm } from "@/components/RunForm";
import { OutputPanel, type RunViewModel } from "@/components/OutputPanel";
import { parseServerTimestamp } from "@/components/OutputPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Check,
  Link,
  ArrowRight,
  Github,
  Package,
  Sparkles,
  BookOpen,
} from "lucide-react";
import { StatusDot } from "@/components/ui/StatusDot";

const EMERALD_BUTTON_CLASS =
  "bg-emerald-600 hover:bg-emerald-700 text-white border-0";

const FLOOM_DOCKER_REPO_URL = "https://github.com/floomhq/floom-docker";
const FLOOM_DOCKER_README_URL =
  "https://github.com/floomhq/floom-docker#readme";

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
  // Optional — the public endpoint may expose source_url in the future.
  source_url?: string | null;
};

type SessionRun = {
  id: string;
  action: string;
  status: string;
  started_at: string;
  duration_ms: number | null;
};

// Fetch featured/recent hub entries publicly (GET /api/hub is public, no auth).
// Using a direct fetch keeps PublicRun self-contained and avoids pulling in the
// authenticated `api` wrapper which reloads the page on 401s.
async function fetchPublicHubEntries(): Promise<HubEntry[]> {
  const res = await fetch("/api/hub");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as HubEntry[];
}

function parseGithubRepo(url: string): string | null {
  const m = url.match(/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/);
  if (!m) return null;
  return `${m[1]}/${m[2]}`;
}

export function PublicRun({ slug }: { slug: string }) {
  const [app, setApp] = useState<PublicApp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [currentRunByAction, setCurrentRunByAction] = useState<
    Record<string, RunRecord>
  >({});
  const [sessionRuns, setSessionRuns] = useState<SessionRun[]>([]);
  const [linkCopied, setLinkCopied] = useState(false);
  const [hubEntries, setHubEntries] = useState<HubEntry[] | null>(null);

  const loadApp = useCallback(() => {
    publicApi
      .getApp(slug)
      .then((data) => {
        setApp(data as PublicApp);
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

  // Lazy-load hub entries for the "More apps" section. Ignore failures — the
  // section simply won't render if the fetch errors or returns empty.
  useEffect(() => {
    let cancelled = false;
    fetchPublicHubEntries()
      .then((entries) => {
        if (cancelled) return;
        setHubEntries(entries);
      })
      .catch(() => {
        if (!cancelled) setHubEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
          // Update session history entry
          setSessionRuns((prev) =>
            prev.map((sr) =>
              sr.id === runId
                ? {
                    ...sr,
                    status: fresh.status,
                    duration_ms: fresh.duration_ms,
                  }
                : sr,
            ),
          );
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
      setSessionRuns((prev) => [
        {
          id: run.id,
          action,
          status: run.status,
          started_at: run.started_at,
          duration_ms: run.duration_ms,
        },
        ...prev,
      ]);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleRefine(
    action: string,
    parentRunId: string,
    feedback: string,
  ) {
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
      setSessionRuns((prev) => [
        {
          id: run.id,
          action,
          status: run.status,
          started_at: run.started_at,
          duration_ms: run.duration_ms,
        },
        ...prev,
      ]);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  function handleViewPastRun(runEntry: SessionRun) {
    publicApi.getRun(slug, runEntry.id).then((fresh) => {
      setCurrentRunByAction((prev) => ({ ...prev, [runEntry.action]: fresh }));
      setActiveTab(runEntry.action);
    });
  }

  function handleShareLink() {
    navigator.clipboard.writeText(window.location.href).then(() => {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    });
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
  const currentRun = activeTab ? currentRunByAction[activeTab] ?? null : null;
  // Kept for future use -- surfaced indirectly via the permanent deploy CTA.
  void currentRun;

  const featuredHubEntries = (hubEntries ?? [])
    .filter((e) => e.slug !== slug)
    .slice(0, 3);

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
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <a
            href="https://floom.dev"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 min-w-0 group"
          >
            <svg
              className="h-5 w-5 shrink-0"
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
            <span
              className="font-semibold text-base tracking-tight shrink-0 group-hover:text-emerald-700 transition-colors"
              style={{ color: "#161512" }}
            >
              Floom Docker
            </span>
            <span className="hidden sm:inline text-xs text-muted-foreground/70 truncate">
              Run any code in one click
            </span>
          </a>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleShareLink}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              title="Copy link"
            >
              {linkCopied ? (
                <>
                  <Check className="size-3" />
                  Link copied!
                </>
              ) : (
                <>
                  <Link className="size-3" />
                  Share
                </>
              )}
            </button>
            <a
              href="#/"
              className="text-sm font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
            >
              Sign in
            </a>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="max-w-4xl mx-auto px-6 py-8 flex-1 w-full">
        {/* About this app */}
        <section className="mb-8">
          <h1
            className="text-2xl font-semibold tracking-tight mb-2"
            style={{ color: "#161512" }}
          >
            {app.name}
          </h1>
          {app.description && (
            <p className="text-base text-muted-foreground mb-3 max-w-2xl">
              {app.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="size-3 text-emerald-600" />
              <span>This is a Floom app.</span>
              <a
                href="#/hub"
                className="text-emerald-700 hover:text-emerald-800 font-medium transition-colors"
              >
                Browse the marketplace
                <ArrowRight className="inline size-3 ml-0.5" />
              </a>
            </span>
            {app.source_url && (
              <span className="inline-flex items-center gap-1.5">
                <Github className="size-3" />
                <span>Source:</span>
                <a
                  href={app.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-foreground transition-colors underline underline-offset-2"
                >
                  {parseGithubRepo(app.source_url) ?? app.source_url}
                </a>
              </span>
            )}
          </div>
        </section>

        {/* Run form + output */}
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
              const actionRun = currentRunByAction[name] ?? null;
              const isRunning =
                actionRun?.status === "pending" ||
                actionRun?.status === "running";
              const publicStreamUrl = actionRun
                ? `/api/public/${encodeURIComponent(slug)}/runs/${encodeURIComponent(actionRun.id)}/stream`
                : undefined;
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
                          run={actionRun ? toViewModel(actionRun) : null}
                          outputSchema={action.outputs}
                          streamUrl={publicStreamUrl}
                          feedbackEnabled={action.feedback === true}
                          onRefine={(parentRunId, feedback) =>
                            handleRefine(name, parentRunId, feedback)
                          }
                        />
                      </CardContent>
                    </Card>
                  </div>
                </TabsContent>
              );
            })}
          </Tabs>
        )}

        {/* Deploy your own -- always visible, not gated on a successful run */}
        <section className="mt-10">
          <div className="rounded-xl border border-emerald-600/25 bg-gradient-to-br from-emerald-50/60 to-white p-6 sm:p-8">
            <div className="flex items-start gap-3 mb-3">
              <div className="rounded-lg bg-emerald-600/10 p-2 shrink-0">
                <Package className="size-5 text-emerald-700" />
              </div>
              <div className="min-w-0">
                <h3
                  className="text-xl font-semibold tracking-tight"
                  style={{ color: "#161512" }}
                >
                  Want your own instance?
                </h3>
                <p className="text-sm text-muted-foreground mt-1 max-w-xl">
                  Run this app and 10+ more on your own server with a single
                  <code className="mx-1 px-1.5 py-0.5 rounded bg-muted text-foreground/90 text-[0.8em] font-mono">
                    docker run
                  </code>
                  command. Free, self-hosted, zero cloud accounts.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3 sm:pl-11">
              <a
                href={FLOOM_DOCKER_README_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium px-4 py-2 transition-colors"
              >
                Get Started
                <ArrowRight className="size-4" />
              </a>
              <a
                href={FLOOM_DOCKER_REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-md border border-border bg-white hover:bg-muted text-foreground text-sm font-medium px-4 py-2 transition-colors"
              >
                <Github className="size-4" />
                View on GitHub
              </a>
            </div>
          </div>
        </section>

        {/* More apps like this */}
        {featuredHubEntries.length > 0 && (
          <section className="mt-10">
            <div className="flex items-end justify-between mb-4">
              <div>
                <h3
                  className="text-lg font-semibold tracking-tight"
                  style={{ color: "#161512" }}
                >
                  More apps on Floom
                </h3>
                <p className="text-sm text-muted-foreground mt-0.5">
                  Hand-picked tools you can self-host the same way.
                </p>
              </div>
              <a
                href="#/hub"
                className="text-sm font-medium text-emerald-700 hover:text-emerald-800 transition-colors shrink-0"
              >
                Browse all
                <ArrowRight className="inline size-3.5 ml-0.5" />
              </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {featuredHubEntries.map((entry) => {
                const repo = parseGithubRepo(entry.source_url);
                return (
                  <div
                    key={entry.id}
                    className="group rounded-lg border border-border bg-white p-4 flex flex-col hover:border-emerald-600/40 hover:shadow-sm transition-all"
                  >
                    <div className="flex items-start gap-2 mb-2">
                      {entry.icon ? (
                        <span className="text-2xl leading-none shrink-0">
                          {entry.icon}
                        </span>
                      ) : (
                        <div className="size-7 rounded bg-emerald-600/10 flex items-center justify-center shrink-0">
                          <Sparkles className="size-3.5 text-emerald-700" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <h4
                          className="font-semibold text-sm tracking-tight truncate"
                          style={{ color: "#161512" }}
                        >
                          {entry.name}
                        </h4>
                        {entry.author && (
                          <p className="text-xs text-muted-foreground/80 truncate">
                            by {entry.author}
                          </p>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2 mb-4 flex-1">
                      {entry.description}
                    </p>
                    <div className="flex items-center justify-between gap-2 mt-auto pt-2 border-t border-border/60">
                      {repo ? (
                        <a
                          href={entry.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors min-w-0"
                          title={repo}
                        >
                          <Github className="size-3 shrink-0" />
                          <span className="truncate">{repo}</span>
                        </a>
                      ) : (
                        <span />
                      )}
                      <a
                        href="#/hub"
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 shrink-0"
                      >
                        Deploy to try
                        <ArrowRight className="size-3" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Session run history -- hidden until the visitor has runs */}
        {sessionRuns.length > 0 && (
          <section className="mt-10">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-3">
              Your runs this session
            </h3>
            <div className="space-y-1">
              {sessionRuns.map((sr) => (
                <button
                  key={sr.id}
                  type="button"
                  onClick={() => handleViewPastRun(sr)}
                  className="w-full flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-muted/50 transition-colors text-left"
                >
                  <StatusDot
                    status={
                      sr.status as
                        | "pending"
                        | "running"
                        | "success"
                        | "error"
                        | "timeout"
                    }
                    size="sm"
                  />
                  <span className="text-foreground min-w-0 truncate flex-1 font-medium">
                    {actionLabel(app, sr.action)}
                  </span>
                  <span className="text-xs text-muted-foreground/70 tabular-nums shrink-0">
                    {formatRelativeTime(sr.started_at)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-border mt-12 py-6">
        <div className="max-w-4xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="text-muted-foreground text-center sm:text-left">
            <span className="font-semibold text-foreground">Floom Docker</span>
            <span className="mx-1.5">·</span>
            <span>Turn any code into a live service</span>
          </div>
          <nav className="flex items-center gap-4">
            <a
              href={FLOOM_DOCKER_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            >
              <Github className="size-3" />
              GitHub
            </a>
            <a
              href={FLOOM_DOCKER_README_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            >
              <BookOpen className="size-3" />
              Docs
            </a>
            <a
              href="#/hub"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            >
              <Sparkles className="size-3" />
              Marketplace
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

function actionLabel(app: PublicApp, actionName: string): string {
  const action = app.manifest.actions[actionName];
  return action?.label ?? actionName;
}

function formatRelativeTime(ts: string): string {
  const ms = parseServerTimestamp(ts);
  const date = ms !== null ? new Date(ms) : new Date(ts);
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? "" : "s"} ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay} day${diffDay === 1 ? "" : "s"} ago`;
}

