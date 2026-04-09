import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  Sparkles,
  ExternalLink,
  Download,
  Loader2,
  Play,
  CheckCircle2,
} from "lucide-react";
import { api } from "@/lib/api";
import type { HubEntry } from "@/lib/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

// Curated display labels for known categories. Unknown categories render as-is.
const CATEGORY_LABELS: Record<string, string> = {
  ai: "AI",
  data: "Data",
  productivity: "Productivity",
  devtools: "Dev tools",
  other: "Other",
};

export function Marketplace() {
  const [entries, setEntries] = useState<HubEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [deployingSlug, setDeployingSlug] = useState<string | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .listHub()
      .then((data) => {
        setEntries(data);
        setErr(null);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const categories = useMemo(() => {
    if (!entries) return [];
    const set = new Set<string>();
    for (const e of entries) if (e.category) set.add(e.category);
    return Array.from(set).sort();
  }, [entries]);

  const filtered = useMemo(() => {
    if (!entries) return null;
    let result = entries;
    const q = query.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q) ||
          (e.author ?? "").toLowerCase().includes(q),
      );
    }
    if (activeCategory) {
      result = result.filter((e) => e.category === activeCategory);
    }
    return result;
  }, [entries, query, activeCategory]);

  async function handleDeploy(entry: HubEntry) {
    setDeployingSlug(entry.slug);
    setDeployError(null);
    try {
      // Parse "https://github.com/owner/name" into "owner/name".
      const repoMatch = entry.source_url.match(
        /github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/,
      );
      if (!repoMatch) {
        throw new Error(`Invalid source_url on hub entry: ${entry.source_url}`);
      }
      const repo = `${repoMatch[1]}/${repoMatch[2]}`;
      const app = await api.importFromGithub(repo);
      // Best-effort deploy-count bump (don't block navigation on failure).
      api.bumpHubDeployCount(entry.slug).catch(() => {});
      window.location.hash = `#/apps/${app.id}`;
    } catch (e) {
      setDeployError(`${entry.name}: ${(e as Error).message}`);
    } finally {
      setDeployingSlug(null);
    }
  }

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load marketplace: {err}
      </div>
    );
  }

  if (entries === null || filtered === null) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  return (
    <div>
      <div className="flex items-baseline justify-between mb-2 gap-3">
        <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
          <Sparkles className="size-5 text-muted-foreground" />
          Marketplace
        </h1>
        <p className="text-sm text-muted-foreground shrink-0">
          {query.trim() || activeCategory
            ? `${filtered.length} of ${entries.length}`
            : `${entries.length} apps`}
        </p>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Click Run to use a live demo instantly, or deploy a copy to your own workspace.
      </p>

      <div className="mb-4 relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search marketplace..."
          aria-label="Search marketplace"
          className="pl-9"
        />
      </div>

      {categories.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveCategory(null)}
            className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-medium transition-colors ${
              activeCategory === null
                ? "bg-foreground text-background"
                : "border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
            }`}
          >
            All
          </button>
          {categories.map((cat) => {
            const isActive = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(isActive ? null : cat)}
                className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-medium transition-colors ${
                  isActive
                    ? "bg-foreground text-background"
                    : "border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                {CATEGORY_LABELS[cat] ?? cat}
              </button>
            );
          })}
        </div>
      )}

      {deployError && (
        <div className="mb-4 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          Failed to deploy: {deployError}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {entries.length === 0
              ? "No apps in the marketplace yet."
              : `No apps match${activeCategory ? ` category "${activeCategory}"` : ""}${
                  query ? ` "${query}"` : ""
                }.`}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((entry) => (
            <HubCard
              key={entry.id}
              entry={entry}
              deploying={deployingSlug === entry.slug}
              onDeploy={() => handleDeploy(entry)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function HubCard({
  entry,
  deploying,
  onDeploy,
}: {
  entry: HubEntry;
  deploying: boolean;
  onDeploy: () => void;
}) {
  return (
    <Card className="h-full flex flex-col">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span className="inline-flex items-center justify-center size-7 rounded-md bg-muted text-sm font-semibold shrink-0">
            {entry.icon || entry.name.charAt(0).toUpperCase()}
          </span>
          <span className="truncate">{entry.name}</span>
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {entry.try_url && (
              <span
                className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-emerald-700 dark:text-emerald-400"
                title="Demo app is live — click Run to try it without deploying"
              >
                <CheckCircle2 className="size-3" />
                Demo ready
              </span>
            )}
            {entry.featured && (
              <span
                className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                title="Featured"
              >
                Featured
              </span>
            )}
          </div>
        </CardTitle>
        <CardDescription className="line-clamp-2">{entry.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {entry.category && (
            <span className="inline-flex items-center h-5 px-1.5 rounded-full border border-border">
              {CATEGORY_LABELS[entry.category] ?? entry.category}
            </span>
          )}
          {entry.author && <span>by {entry.author}</span>}
          <span className="ml-auto tabular-nums">
            {entry.deploy_count} {entry.deploy_count === 1 ? "deploy" : "deploys"}
          </span>
        </div>
        <div className="flex items-center gap-2 mt-auto pt-2">
          {entry.try_url ? (
            <>
              {/* Primary emerald CTA: opens the shared public run page.
                  No login required — the app is already deployed and
                  published in the shared hub-demos workspace. Secondary
                  action is "Deploy to my instance" to fork it. */}
              <a
                href={entry.try_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium flex-1 transition-colors"
                onClick={(e) => e.stopPropagation()}
                title="Run this app (no deploy needed)"
              >
                <Play className="size-3.5" />
                Run
              </a>
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                onClick={onDeploy}
                disabled={deploying}
                title="Deploy to my instance"
              >
                {deploying ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              className="h-8 flex-1"
              onClick={onDeploy}
              disabled={deploying}
              title="Demo not available yet — deploy to your own instance instead"
            >
              {deploying ? (
                <>
                  <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                  Deploying
                </>
              ) : (
                <>
                  <Download className="size-3.5 mr-1.5" />
                  Deploy to my instance
                </>
              )}
            </Button>
          )}
          <a
            href={entry.source_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center justify-center size-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="View on GitHub"
            onClick={(e) => e.stopPropagation()}
          >
            <ExternalLink className="size-3.5" />
          </a>
        </div>
      </CardContent>
    </Card>
  );
}
