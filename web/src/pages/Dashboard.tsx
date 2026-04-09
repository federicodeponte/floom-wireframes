import { useCallback, useEffect, useMemo, useState } from "react";
import { Search, Plus, Pencil, Trash2, ChevronDown, ChevronRight, FolderOpen, MoreHorizontal, Github } from "lucide-react";
import { api } from "@/lib/api";
import type { AppSummary, FolderSummary } from "@/lib/types";
import { getLabelColor } from "@/lib/label-colors";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusDot } from "@/components/ui/StatusDot";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { ImportFromGithubDialog } from "@/components/ImportFromGithubDialog";

export function Dashboard() {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const loadFolders = useCallback(() => {
    api.listFolders().then(setFolders).catch(() => {});
  }, []);

  const reloadAll = useCallback(() => {
    api.listApps().then(setApps).catch(() => {});
    loadFolders();
  }, [loadFolders]);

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

  function toggleFolder(id: string) {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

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

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 sm:gap-4 mb-4">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Apps</h1>
          <button
            type="button"
            onClick={() => setShowNewFolder(true)}
            className="inline-flex items-center justify-center size-6 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="New folder"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            className="h-8"
            onClick={() => setShowImport(true)}
          >
            <Github className="size-3.5 mr-1.5" />
            <span className="hidden sm:inline">Import from </span>GitHub
          </Button>
          <p className="text-sm text-muted-foreground shrink-0">
            {query.trim() || activeLabel
              ? `${filteredApps.length} of ${apps.length}`
              : `${apps.length} deployed`}
          </p>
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
      ) : hasFolders ? (
        <div className="space-y-6">
          {/* Render each folder */}
          {folders.map((folder) => {
            const folderApps = folderMap.get(folder.id) ?? [];
            if (folderApps.length === 0 && (query.trim() || activeLabel)) return null;
            const isCollapsed = collapsedFolders.has(folder.id);
            const isRenaming = renamingFolder === folder.id;
            return (
              <div key={folder.id}>
                <div className="flex items-center gap-2 mb-3">
                  <button
                    type="button"
                    onClick={() => toggleFolder(folder.id)}
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground hover:text-foreground/80 transition-colors"
                  >
                    {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                    <FolderOpen className="size-4 text-muted-foreground" />
                    {isRenaming ? (
                      <Input
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        className="h-6 text-sm w-40"
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter") handleRenameFolder(folder.id);
                          if (e.key === "Escape") { setRenamingFolder(null); setRenameValue(""); }
                        }}
                      />
                    ) : (
                      <span>{folder.name}</span>
                    )}
                  </button>
                  <span className="text-xs text-muted-foreground">
                    {folderApps.length}
                  </span>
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
                {!isCollapsed && (
                  folderApps.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pl-6">
                      {folderApps.map((app) => (
                        <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground pl-6">No apps in this folder.</p>
                  )
                )}
              </div>
            );
          })}
          {/* Ungrouped apps */}
          {ungroupedApps.length > 0 && (
            <div>
              {folders.length > 0 && (
                <p className="text-sm font-medium text-muted-foreground mb-3">Ungrouped</p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {ungroupedApps.map((app) => (
                  <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredApps.map((app) => (
            <AppCard key={app.id} app={app} folders={folders} onMoved={reloadAll} />
          ))}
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
  return (
    <div className="relative group/card">
      <a href={`#/apps/${app.id}`} className="block group">
        <Card className="h-full transition-colors group-hover:ring-foreground/20">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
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
              <span className="truncate">{app.name}</span>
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
          </CardContent>
        </Card>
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

function EmptyState({ onImportFromGithub }: { onImportFromGithub?: () => void }) {
  return (
    <div className="max-w-2xl mx-auto mt-16 text-center">
      <h1 className="text-2xl font-semibold tracking-tight mb-2">
        No apps yet
      </h1>
      <p className="text-sm text-muted-foreground mb-6">
        Deploy your first Python app via the API. Floom Docker builds a
        container per app and exposes it as a form and a JSON endpoint.
      </p>
      <div className="flex items-center justify-center gap-3 mb-8">
        <Button onClick={onImportFromGithub} disabled={!onImportFromGithub}>
          <Github className="size-4 mr-1.5" />
          Import from GitHub
        </Button>
        <a
          href="#/marketplace"
          className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2"
        >
          Browse the Marketplace
        </a>
      </div>
      <div className="text-left rounded-xl border border-border bg-card p-4">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
          Deploy a one-file app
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
      <p className="mt-6 text-xs text-muted-foreground">
        For multi-file apps, POST a zip with <code>app.py</code> at the root.
        Use <code>manifest_version: "2.0"</code> and an <code>actions</code>{" "}
        object for multi-action apps.
      </p>
    </div>
  );
}
