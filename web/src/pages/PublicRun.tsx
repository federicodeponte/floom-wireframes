import { useEffect, useState, useCallback } from "react";
import { publicApi, api } from "@/lib/api";
import type { RunRecord, ActionSpec, HubEntry } from "@/lib/types";
import { RunForm } from "@/components/RunForm";
import { OutputPanel, type RunViewModel } from "@/components/OutputPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Check,
  Link,
  ArrowRight,
  Github,
  ArrowLeft,
  Sparkles,
  Plus,
  Loader2,
  FileText,
} from "lucide-react";
import { generateAppIcon } from "@/lib/app-icon";

const EMERALD_BUTTON_CLASS =
  "bg-emerald-600 hover:bg-emerald-700 text-white border-0";

const FLOOM_DOCKER_REPO_URL = "https://github.com/floomhq/floom-docker";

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
  // Optional -- the public endpoint may expose source_url in the future.
  source_url?: string | null;
  author?: string | null;
};

// Fetch featured/recent hub entries publicly (GET /api/hub is public, no auth).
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
  const [linkCopied, setLinkCopied] = useState(false);
  const [hubEntries, setHubEntries] = useState<HubEntry[] | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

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

  // Lazy-load hub entries for the "More apps" section. Ignore failures -- the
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

  // Check if user is logged in (has a valid session cookie)
  useEffect(() => {
    api
      .me()
      .then((res) => setIsLoggedIn(res.authenticated))
      .catch(() => setIsLoggedIn(false));
  }, []);

  async function handleClone() {
    setCloning(true);
    setCloneError(null);
    try {
      const newApp = await publicApi.cloneApp(slug);
      window.location.hash = `#/apps/${newApp.id}`;
    } catch (e) {
      setCloneError((e as Error).message);
    } finally {
      setCloning(false);
    }
  }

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
    } catch (e) {
      setErr((e as Error).message);
    }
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
  const sourceRepo = app.source_url ? parseGithubRepo(app.source_url) : null;

  const featuredHubEntries = (hubEntries ?? [])
    .filter((e) => e.slug !== slug)
    .slice(0, 5);

  return (
    <div
      className="min-h-screen text-foreground flex flex-col"
      style={{ backgroundColor: "#fafaf7" }}
    >
      {/* Header: logo + share + sign in */}
      <header
        className="border-b border-border"
        style={{ backgroundColor: "#ffffff" }}
      >
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-3">
          <a
            href="https://floom.dev"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 min-w-0 group shrink-0"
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
              className="font-semibold text-sm sm:text-base tracking-tight group-hover:text-emerald-700 transition-colors"
              style={{ color: "#161512" }}
            >
              Floom Docker
            </span>
          </a>
          <div className="flex items-center gap-1 sm:gap-3 shrink-0">
            {isLoggedIn ? (
              <button
                type="button"
                onClick={handleClone}
                disabled={cloning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium transition-colors disabled:opacity-60"
              >
                {cloning ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Plus className="size-3.5" />
                )}
                {cloning ? "Adding..." : "Add to my apps"}
              </button>
            ) : (
              <a
                href="#/"
                className="text-sm font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
              >
                Sign in to deploy
              </a>
            )}
            {cloneError && (
              <span className="text-xs text-destructive">{cloneError}</span>
            )}
            <button
              type="button"
              onClick={handleShareLink}
              className="inline-flex items-center justify-center size-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              title="Copy link to this app"
              aria-label="Copy link"
            >
              {linkCopied ? (
                <Check className="size-4" />
              ) : (
                <Link className="size-4" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main: app header + run form */}
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 flex-1 w-full">
        {/* App header (merges previous "About this app" into the main content) */}
        <div className="mb-6">
          <a
            href="#/marketplace"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-3 transition-colors"
          >
            <ArrowLeft className="size-3" />
            Back to Marketplace
          </a>
          <div className="flex items-center gap-3 mb-1.5">
            <img src={generateAppIcon(app.name)} alt="" className="size-10 rounded-lg shrink-0" />
            <h1
              className="text-2xl sm:text-3xl font-semibold tracking-tight"
              style={{ color: "#161512" }}
            >
              {app.name}
            </h1>
          </div>
          {app.description && (
            <p className="text-sm sm:text-base text-muted-foreground max-w-2xl">
              {app.description}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {app.author && <span>By {app.author}</span>}
            {app.author && sourceRepo && <span aria-hidden>·</span>}
            {sourceRepo && app.source_url && (
              <span className="inline-flex items-center gap-1">
                <Github className="size-3" />
                <span>Source:</span>
                <a
                  href={app.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-foreground transition-colors underline underline-offset-2 truncate max-w-[220px]"
                >
                  {sourceRepo}
                </a>
              </span>
            )}
          </div>
        </div>

        {/* Run form + output */}
        {activeTab && actionNames.length > 0 && (
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as string)}
          >
            {actionNames.length > 1 && (
              <TabsList variant="line" className="h-auto flex-wrap">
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
                <TabsContent key={name} value={name} className="pt-4 sm:pt-6">
                  {actionNames.length > 1 && action.description && (
                    <p className="text-sm text-muted-foreground mt-1 mb-4 max-w-2xl">
                      {action.description}
                    </p>
                  )}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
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
      </main>

      {/* Footer: discovery strip + one-line CTA + small footer bar */}
      <footer className="border-t border-border mt-10 sm:mt-12">
        {/* More apps strip */}
        {featuredHubEntries.length > 0 && (
          <div className="border-b border-border bg-white">
            <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
              <div className="flex items-end justify-between mb-3 gap-3">
                <h3
                  className="text-sm sm:text-base font-semibold tracking-tight"
                  style={{ color: "#161512" }}
                >
                  More apps on Floom
                </h3>
                <a
                  href="#/marketplace"
                  className="text-xs sm:text-sm font-medium text-emerald-700 hover:text-emerald-800 transition-colors shrink-0"
                >
                  Browse all
                  <ArrowRight className="inline size-3.5 ml-0.5" />
                </a>
              </div>
              {/* Horizontal scroll strip on mobile, grid on desktop */}
              <div className="flex gap-3 overflow-x-auto sm:grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 sm:gap-3 -mx-4 px-4 sm:mx-0 sm:px-0 pb-2 sm:pb-0 snap-x snap-mandatory sm:snap-none">
                {featuredHubEntries.map((entry) => {
                  const tryUrl = entry.try_url;
                  const href = tryUrl || "#/marketplace";
                  return (
                    <a
                      key={entry.id}
                      href={href}
                      target={tryUrl ? "_blank" : undefined}
                      rel={tryUrl ? "noreferrer" : undefined}
                      className="group rounded-lg border border-border bg-white p-3 flex flex-col hover:border-emerald-600/40 hover:shadow-sm transition-all min-w-[220px] sm:min-w-0 shrink-0 sm:shrink snap-start"
                    >
                      <div className="flex items-start gap-2 mb-1.5">
                        {entry.icon ? (
                          <span className="text-xl leading-none shrink-0">
                            {entry.icon}
                          </span>
                        ) : (
                          <div className="size-6 rounded bg-emerald-600/10 flex items-center justify-center shrink-0">
                            <Sparkles className="size-3 text-emerald-700" />
                          </div>
                        )}
                        <h4
                          className="font-semibold text-sm tracking-tight truncate flex-1"
                          style={{ color: "#161512" }}
                        >
                          {entry.name}
                        </h4>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2 flex-1">
                        {entry.description}
                      </p>
                    </a>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* One-line CTA */}
        <div className="bg-white border-b border-border">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-4 text-sm">
            <p className="text-muted-foreground">
              Want your own instance? Run{" "}
              <code className="px-1.5 py-0.5 rounded bg-muted text-foreground/90 text-xs font-mono">
                docker run floomhq/floom-docker
              </code>
            </p>
            <a
              href={FLOOM_DOCKER_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700 hover:text-emerald-800 transition-colors shrink-0"
            >
              <Github className="size-3.5" />
              GitHub
              <ArrowRight className="size-3" />
            </a>
          </div>
        </div>

        {/* Small footer bar */}
        <div className="py-5">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="text-center sm:text-left">
              <span className="font-semibold text-foreground">Floom Docker</span>
              <span className="mx-1.5">·</span>
              <span>Turn any code into a live service</span>
            </div>
            <nav className="flex items-center gap-4">
              <a
                href={`#/p/${slug}/docs`}
                className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              >
                <FileText className="size-3" />
                API Docs
              </a>
              <a
                href={FLOOM_DOCKER_REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              >
                <Github className="size-3" />
                GitHub
              </a>
              <a
                href="#/marketplace"
                className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              >
                <Sparkles className="size-3" />
                Marketplace
              </a>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
