import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Search, Plus, Pencil, Trash2, FolderOpen, MoreHorizontal, Github, Play } from "lucide-react";
import { api } from "@/lib/api";
import type { AppSummary, FolderSummary } from "@/lib/types";
import { getLabelColor } from "@/lib/label-colors";
import { generateAppIcon } from "@/lib/app-icon";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusDot } from "@/components/ui/StatusDot";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { ImportFromGithubDialog } from "@/components/ImportFromGithubDialog";

function timeAgo(dateStr: string): string {
  const d = new Date(dateStr + (dateStr.endsWith("Z") ? "" : "Z"));
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return d.toLocaleDateString();
}

export function Dashboard() {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [stats, setStats] = useState<{
    total_runs: number;
    success_rate: number;
  } | null>(null);

  const loadFolders = useCallback(() => {
    api.listFolders().then(setFolders).catch(() => {});
  }, []);

  const reloadAll = useCallback(() => {
    api.listApps().then(setApps).catch(() => {});
    loadFolders();
  }, [loadFolders]);

  // Load analytics for the stat line
  useEffect(() => {
    api.getAnalytics().then((data) => {
      setStats({
        total_runs: data.overview.total_runs,
        success_rate: data.overview.success_rate,
      });
    }).catch(() => {});
  }, []);

  // Poll the app list every 5s so lifecycle changes (deploying -> active,
  // failed, etc.) reflect without a manual refresh.
  useEffect(() => {
    let alive = true;
    const fetchApps = (isInitial: boolean) => {
      api
        .listApps()
        .then((data) => {
          if (!alive) return;
          setApps(data);
          if (isInitial) setErr(null);
        })
        .catch((e: Error) => {
          if (!alive) return;
          if (isInitial) setErr(e.message);
        });
    };
    fetchApps(true);
    loadFolders();
    const interval = setInterval(() => fetchApps(false), 5000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [loadFolders]);

  // Collect all unique labels across apps
  const allLabels = useMemo(() => {
    if (!apps) return [];
    const set = new Set<string>();
    for (const app of apps) {
      for (const label of app.labels ?? []) set.add(label);
    }
    return Array.from(set).sort();
  }, [apps]);

  const filteredApps = useMemo(() => {
    if (apps === null) return null;
    let result = apps;
    const q = query.trim().toLowerCase();
    if (q) {
      result = result.filter((app) => {
        const name = app.name?.toLowerCase() ?? "";
        const description = app.description?.toLowerCase() ?? "";
        return name.includes(q) || description.includes(q);
      });
    }
    if (activeLabel) {
      result = result.filter((app) => (app.labels ?? []).includes(activeLabel));
    }
    return result;
  }, [apps, query, activeLabel]);

  async function handleCreateFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    await api.createFolder(name);
    setNewFolderName("");
    setShowNewFolder(false);
    loadFolders();
  }

  async function handleRenameFolder(id: string) {
    const name = renameValue.trim();
    if (!name) return;
    await api.renameFolder(id, name);
    setRenamingFolder(null);
    setRenameValue("");
    loadFolders();
  }

  async function handleDeleteFolder(id: string) {
    if (!confirm("Delete this folder? Apps inside will be moved to the root.")) return;
    await api.deleteFolder(id);
    loadFolders();
  }

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load apps: {err}
      </div>
    );
  }

  if (apps === null || filteredApps === null) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  if (apps.length === 0) {
    return (
      <>
        <EmptyState onImportFromGithub={() => setShowImport(true)} />
        <ImportFromGithubDialog
          open={showImport}
          onOpenChange={setShowImport}
          onImported={reloadAll}
        />
      </>
    );
  }

  // Group filtered apps by folder
  const folderMap = new Map<string | null, AppSummary[]>();
  for (const app of filteredApps) {
    const key = app.folder_id ?? null;
    if (!folderMap.has(key)) folderMap.set(key, []);
    folderMap.get(key)!.push(app);
  }

  const hasFolders = folders.length > 0;
  const ungroupedApps = folderMap.get(null) ?? [];

  // Compute today's runs for stat line
  const todayRunCount = stats?.total_runs ?? 0;
  const successPct = stats?.success_rate != null ? Math.round(stats.success_rate * 100) : null;

  return (
    <div>
      {/* Welcome header with stats */}
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 sm:gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your apps</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {apps.length} {apps.length === 1 ? "app" : "apps"}
            {todayRunCount > 0 && (
              <span>
                {" "}&middot; {todayRunCount} {todayRunCount === 1 ? "run" : "runs"} total
              </span>
            )}
            {successPct !== null && todayRunCount > 0 && (
              <span> &middot; {successPct}% success</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowNewFolder(true)}
            className="inline-flex items-center justify-center size-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="New folder"
          >
            <Plus className="size-3.5" />
          </button>
          <Button
            size="sm"
            variant="outline"
            className="h-8"
            onClick={() => setShowImport(true)}
          >
            <Github className="size-3.5 mr-1.5" />
            <span className="hidden sm:inline">Import from </span>GitHub
          </Button>
        </div>
      </div>

      <ImportFromGithubDialog
        open={showImport}
        onOpenChange={setShowImport}
        onImported={reloadAll}
      />

      <div className="mb-4 relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search apps by name or description..."
          aria-label="Search apps"
          className="pl-9"
        />
      </div>

      {/* Label filter chips */}
      {allLabels.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveLabel(null)}
            className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-medium transition-colors ${
              activeLabel === null
                ? "bg-foreground text-background"
                : "border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
            }`}
          >
            All
          </button>
          {allLabels.map((label) => {
            const isActive = activeLabel === label;
            const colors = getLabelColor(label);
            return (
              <button
                key={label}
                type="button"
                onClick={() => setActiveLabel(isActive ? null : label)}
                className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-medium transition-colors ${
                  isActive
                    ? "bg-foreground text-background"
                    : `${colors.bg} ${colors.text} hover:opacity-80`
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {/* New folder input */}
      {showNewFolder && (
        <div className="mb-4 flex items-center gap-2 max-w-md">
          <Input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Folder name..."
            className="h-8 text-sm"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateFolder();
              if (e.key === "Escape") { setShowNewFolder(false); setNewFolderName(""); }
            }}
          />
          <Button size="sm" className="h-8" onClick={handleCreateFolder} disabled={!newFolderName.trim()}>
            Create
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => { setShowNewFolder(false); setNewFolderName(""); }}
          >
            Cancel
          </Button>
        </div>
      )}

      {filteredApps.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            No apps match{activeLabel ? ` label "${activeLabel}"` : ""}{query ? ` "${query}"` : ""}.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {hasFolders ? (
            <>
              {folders.map((folder) => {
                const folderApps = folderMap.get(folder.id) ?? [];
                if (folderApps.length === 0 && (query.trim() || activeLabel)) return null;
                const isRenaming = renamingFolder === folder.id;
                return (
                  <FolderSection key={folder.id}>
                    {/* Folder heading spans all columns */}
                    <div className="col-span-full flex items-center gap-2 pt-2 first:pt-0">
                      <FolderOpen className="size-3.5 text-muted-foreground" />
                      {isRenaming ? (
                        <Input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          className="h-6 text-sm w-40"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleRenameFolder(folder.id);
                            if (e.key === "Escape") { setRenamingFolder(null); setRenameValue(""); }
                          }}
                        />
                      ) : (
                        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                          {folder.name}
                        </span>
                      )}
                      {!isRenaming && (
                        <>
                          <button
                            type="button"
                            onClick={() => { setRenamingFolder(folder.id); setRenameValue(folder.name); }}
                            className="text-muted-foreground hover:text-foreground transition-colors"
                            title="Rename folder"
                          >
                            <Pencil className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFolder(folder.id)}
                            className="text-muted-foreground hover:text-destructive transition-colors"
                            title="Delete folder"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </>
                      )}
                    </div>
                    {folderApps.length > 0 ? (
                      folderApps.map((app) => (
                        <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
                      ))
                    ) : (
                      <p className="col-span-full text-xs text-muted-foreground">No apps in this folder.</p>
                    )}
                  </FolderSection>
                );
              })}
              {ungroupedApps.length > 0 && (
                <FolderSection>
                  {folders.length > 0 && (
                    <div className="col-span-full flex items-center gap-2 pt-2">
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                        Ungrouped
                      </span>
                    </div>
                  )}
                  {ungroupedApps.map((app) => (
                    <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
                  ))}
                </FolderSection>
              )}
            </>
          ) : (
            filteredApps.map((app) => (
              <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
            ))
          )}
        </div>
      )}
    </div>
  );
}

function AppCard({
  app,
  folders,
  onMoved,
}: {
  app: AppSummary;
  folders?: FolderSummary[];
  onMoved?: () => void;
}) {
  const iconSrc = generateAppIcon(app.name, app.icon_url);
  const lastRun = app.last_run;

  return (
    <div className="relative group/card">
      <a href={`#/apps/${app.id}`} className="block group">
        <Card className="h-full transition-all group-hover:ring-1 group-hover:ring-foreground/20 group-hover:shadow-md group-hover:-translate-y-0.5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2.5">
              <img
                src={iconSrc}
                alt=""
                className="size-8 rounded-lg shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-base font-semibold">{app.name}</span>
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
                </div>
              </div>
            </CardTitle>
            <CardDescription className="line-clamp-2">
              {app.description}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-1.5">
              {(app.labels ?? []).map((label) => {
                const colors = getLabelColor(label);
                return (
                  <span
                    key={label}
                    className={`inline-flex items-center h-4.5 px-1.5 rounded-full text-[10px] font-medium ${colors.bg} ${colors.text}`}
                  >
                    {label}
                  </span>
                );
              })}
              {Object.keys(app.manifest.actions).map((name) => (
                <Badge key={name} variant="outline" className="text-[10px]">
                  {name}
                </Badge>
              ))}
            </div>
            {/* Last run indicator */}
            {lastRun && (
              <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <StatusDot
                  status={
                    lastRun.status === "success"
                      ? "success"
                      : lastRun.status === "error" || lastRun.status === "timeout"
                        ? "error"
                        : "running"
                  }
                  size="xs"
                />
                <span>Last run {timeAgo(lastRun.started_at)}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </a>
      {/* Quick-run button on hover */}
      <a
        href={`#/apps/${app.id}`}
        className="absolute bottom-3 right-3 z-10 inline-flex items-center justify-center size-7 rounded-md bg-emerald-600 text-white opacity-0 group-hover/card:opacity-100 transition-all hover:bg-emerald-700 shadow-sm"
        title="Run app"
        onClick={(e) => e.stopPropagation()}
      >
        <Play className="size-3.5 ml-0.5" />
      </a>
      {/* Move to folder menu */}
      {folders && folders.length > 0 && onMoved && (
        <MoveToMenu app={app} folders={folders} onMoved={onMoved} />
      )}
    </div>
  );
}

function MoveToMenu({
  app,
  folders,
  onMoved,
}: {
  app: AppSummary;
  folders: FolderSummary[];
  onMoved: () => void;
}) {
  const [moving, setMoving] = useState(false);

  async function handleMove(folderId: string | null) {
    setMoving(true);
    try {
      await api.updateApp(app.id, { folder_id: folderId });
      onMoved();
    } catch {
      // non-fatal
    } finally {
      setMoving(false);
    }
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="absolute top-2 right-2 z-10 inline-flex items-center justify-center size-7 rounded-md bg-background/80 backdrop-blur-sm border border-border text-muted-foreground hover:text-foreground opacity-0 group-hover/card:opacity-100 transition-opacity"
            title="Move to folder"
            onClick={(e) => e.preventDefault()}
          >
            <MoreHorizontal className="size-4" />
          </button>
        }
      />
      <PopoverContent align="end" className="w-48 p-1" showCloseButton={false}>
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Move to folder</p>
        {app.folder_id && (
          <button
            type="button"
            disabled={moving}
            onClick={() => handleMove(null)}
            className="w-full text-left px-2 py-1.5 text-sm hover:bg-muted rounded-md transition-colors disabled:opacity-50"
          >
            No folder
          </button>
        )}
        {folders
          .filter((f) => f.id !== app.folder_id)
          .map((folder) => (
            <button
              key={folder.id}
              type="button"
              disabled={moving}
              onClick={() => handleMove(folder.id)}
              className="w-full text-left px-2 py-1.5 text-sm hover:bg-muted rounded-md transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              <FolderOpen className="size-3.5 text-muted-foreground" />
              {folder.name}
            </button>
          ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Renders children as a React.Fragment so they flow into the parent grid
 * naturally. The folder heading uses col-span-full to span all columns.
 */
function FolderSection({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function EmptyState({ onImportFromGithub }: { onImportFromGithub?: () => void }) {
  return (
    <div className="max-w-2xl mx-auto mt-12">
      {/* Hero card */}
      <div className="rounded-2xl border border-border bg-card p-8 sm:p-10 text-center">
        <div className="mx-auto mb-6 flex items-center justify-center">
          <svg className="size-16 text-muted-foreground/30" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z" fill="currentColor" />
          </svg>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight mb-2">
          Deploy your first app
        </h1>
        <p className="text-sm text-muted-foreground mb-8 max-w-md mx-auto">
          Floom Docker builds a container per app and exposes it as a form and
          a JSON endpoint. Import from GitHub or deploy via the API.
        </p>
        <div className="flex items-center justify-center gap-3 mb-8">
          <Button
            size="lg"
            className="bg-emerald-600 hover:bg-emerald-700 text-white border-0"
            onClick={onImportFromGithub}
            disabled={!onImportFromGithub}
          >
            <Github className="size-4 mr-2" />
            Import from GitHub
          </Button>
          <a
            href="#/marketplace"
            className="inline-flex items-center gap-1.5 h-10 px-4 rounded-md border border-border text-sm font-medium hover:bg-muted transition-colors"
          >
            Browse Marketplace
          </a>
        </div>
      </div>

      {/* Quick start */}
      <div className="mt-6 rounded-xl border border-border bg-card p-4">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
          Deploy a one-file app via API
        </p>
        <pre className="text-xs overflow-x-auto">
{`curl -X POST http://localhost:3000/api/apps \\
  -H "Content-Type: application/json" \\
  -d '{
    "code": "def run(name: str):\\n    return {\\"greeting\\": f\\"Hello, {name}!\\"}",
    "manifest": {
      "name": "Hello",
      "description": "Greet someone",
      "inputs": [
        {"name": "name", "type": "text", "label": "Your name", "required": true}
      ],
      "outputs": [
        {"name": "greeting", "type": "text", "label": "Greeting"}
      ],
      "manifest_version": "1.0"
    }
  }'`}
        </pre>
      </div>
      <p className="mt-4 text-xs text-muted-foreground text-center">
        For multi-file apps, POST a zip with <code>app.py</code> at the root.
      </p>
    </div>
  );
}
