import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  ExternalLink,
  Loader2,
  Play,
  Plus,
} from "lucide-react";
import { api } from "@/lib/api";
import type { HubEntry } from "@/lib/types";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/**
 * Collapse 10 raw categories into 4 display groups.
 * Unknown categories fall through as-is.
 */
const CATEGORY_MAP: Record<string, string> = {
  ai: "AI",
  seo: "AI",
  automation: "AI",
  devtools: "Developer Tools",
  tools: "Developer Tools",
  utilities: "Developer Tools",
  data: "Data",
  business: "Data",
  productivity: "Productivity",
  web: "Productivity",
};

function displayCategory(raw: string | null): string {
  if (!raw) return "Other";
  return CATEGORY_MAP[raw] ?? raw;
}

const CATEGORY_ORDER = ["All", "AI", "Developer Tools", "Data", "Productivity"];

export function Marketplace() {
  const [entries, setEntries] = useState<HubEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("All");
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
    if (activeCategory !== "All") {
      result = result.filter(
        (e) => displayCategory(e.category) === activeCategory,
      );
    }
    // Featured first, then by name
    return [...result].sort((a, b) => {
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [entries, query, activeCategory]);

  async function handleDeploy(entry: HubEntry) {
    setDeployingSlug(entry.slug);
    setDeployError(null);
    try {
      const repoMatch = entry.source_url.match(
        /github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/,
      );
      if (!repoMatch) {
        throw new Error(`Invalid source_url on hub entry: ${entry.source_url}`);
      }
      const repo = `${repoMatch[1]}/${repoMatch[2]}`;
      const app = await api.importFromGithub(repo);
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
      {/* Header */}
      <div className="flex items-baseline justify-between mb-1 gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Marketplace</h1>
        <span className="text-sm text-muted-foreground tabular-nums shrink-0">
          {query.trim() || activeCategory !== "All"
            ? `${filtered.length} of ${entries.length} apps`
            : `${entries.length} apps`}
        </span>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Discover and run apps instantly. Deploy to your workspace in one click.
      </p>

      {/* Search */}
      <div className="mb-5 relative max-w-md">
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

      {/* Category tabs */}
      <div className="mb-6 flex items-center gap-1 border-b border-border">
        {CATEGORY_ORDER.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setActiveCategory(cat)}
            className={`px-3 py-2 text-sm font-medium transition-colors relative ${
              activeCategory === cat
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {cat}
            {activeCategory === cat && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-foreground rounded-full" />
            )}
          </button>
        ))}
      </div>

      {/* Deploy error */}
      {deployError && (
        <div className="mb-4 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          Failed to deploy: {deployError}
        </div>
      )}

      {/* Grid */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {entries.length === 0
              ? "No apps in the marketplace yet."
              : `No apps match${activeCategory !== "All" ? ` "${activeCategory}"` : ""}${
                  query ? ` "${query}"` : ""
                }.`}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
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
  const category = displayCategory(entry.category);

  return (
    <div className="flex flex-col rounded-lg border border-border bg-card p-5 hover:ring-1 hover:ring-foreground/10 transition-all">
      {/* Name */}
      <h3 className="text-base font-semibold text-foreground truncate">
        {entry.name}
      </h3>

      {/* Description */}
      <p className="mt-1.5 text-sm text-muted-foreground line-clamp-2 min-h-[2.5rem]">
        {entry.description}
      </p>

      {/* Author + category */}
      <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        {entry.author && <span>by {entry.author}</span>}
        {entry.author && category && <span aria-hidden="true">&middot;</span>}
        {category && (
          <span className="lowercase">{category.toLowerCase()}</span>
        )}
        {entry.deploy_count > 0 && (
          <>
            <span aria-hidden="true">&middot;</span>
            <span className="tabular-nums">
              {entry.deploy_count} {entry.deploy_count === 1 ? "deploy" : "deploys"}
            </span>
          </>
        )}
      </div>

      {/* Actions */}
      <div className="mt-4 pt-3 border-t border-border/50 flex items-center justify-between">
        <a
          href={entry.source_url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalLink className="size-3" />
          Source
        </a>
        <div className="flex items-center gap-2">
          {entry.try_url && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                window.open(entry.try_url, "_blank");
              }}
              className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md border border-emerald-600/30 text-emerald-700 dark:text-emerald-400 text-xs font-medium hover:bg-emerald-600/5 transition-colors cursor-pointer"
              title="Run this app (no deploy needed)"
            >
              <Play className="size-3" />
              Run
            </button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-3 text-xs"
            onClick={onDeploy}
            disabled={deploying}
            title="Deploy to my workspace"
          >
            {deploying ? (
              <>
                <Loader2 className="size-3 mr-1 animate-spin" />
                Deploying
              </>
            ) : (
              <>
                <Plus className="size-3 mr-1" />
                Deploy
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
