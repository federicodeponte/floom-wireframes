import { useEffect, useState, useMemo } from "react";
import { api } from "@/lib/api";
import type {
  AppSummary,
  FolderSummary,
  Workflow,
  WorkflowStep,
  SecretSummary,
  DocumentSummary,
  OAuthConnection,
} from "@/lib/types";
import { StatusDot } from "@/components/ui/StatusDot";
import { Badge } from "@/components/ui/badge";

// ---------------------------------------------------------------------------
// Company Engine — a visual map of the entire workspace
// ---------------------------------------------------------------------------

type EngineData = {
  apps: AppSummary[];
  folders: FolderSummary[];
  workflows: Workflow[];
  documents: DocumentSummary[];
  secrets: SecretSummary[];
  connections: OAuthConnection[];
};

function humanCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  const [min, hour, , , dayOfWeek] = parts;
  const hh = hour === "*" ? null : hour.padStart(2, "0");
  const mm = min === "*" ? "00" : min.padStart(2, "0");
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  if (hour === "*" && min.startsWith("*/")) return `every ${min.slice(2)} min`;
  if (hour === "*") return `every hour at :${mm}`;
  if (dayOfWeek !== "*" && hh) {
    const dayName = days[Number(dayOfWeek)] ?? dayOfWeek;
    return `${dayName} at ${hh}:${mm}`;
  }
  if (hh) return `daily at ${hh}:${mm}`;
  return cron;
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 0) return "just now";
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

function docTypeBadge(name: string): string {
  const ext = name.split(".").pop()?.toUpperCase() ?? "";
  if (["MD", "TXT", "CSV", "PDF", "JSON", "YAML", "YML", "DOCX"].includes(ext)) return ext;
  return "DOC";
}

export function Engine() {
  const [data, setData] = useState<EngineData | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.listApps(),
      api.listFolders(),
      api.listWorkflows(),
      api.listDocuments(),
      api.listSecrets(),
      api.listConnections(),
    ])
      .then(([apps, folders, workflows, documents, secrets, connections]) => {
        if (!alive) return;
        setData({ apps, folders, workflows, documents, secrets, connections });
      })
      .catch((e: Error) => {
        if (!alive) return;
        setErr(e.message);
      });
    return () => { alive = false; };
  }, []);

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load workspace data: {err}
      </div>
    );
  }

  if (!data) {
    return <div className="text-sm text-muted-foreground">Loading engine view...</div>;
  }

  return (
    <div className="space-y-8">
      <EngineHeader />
      <KnowledgeLayer documents={data.documents} folders={data.folders} />
      <AppsGrid apps={data.apps} folders={data.folders} documents={data.documents} />
      <WorkflowsSection workflows={data.workflows} apps={data.apps} />
      <InfraBar secrets={data.secrets} connections={data.connections} apps={data.apps} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Header
// ---------------------------------------------------------------------------

function EngineHeader() {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Company Engine</h1>
      <p className="text-sm text-muted-foreground mt-1">
        How your workspace works together, powered by Floom Docker
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Knowledge Layer
// ---------------------------------------------------------------------------

function KnowledgeLayer({
  documents,
  folders,
}: {
  documents: DocumentSummary[];
  folders: FolderSummary[];
}) {
  const folderMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of folders) m.set(f.id, f.name);
    return m;
  }, [folders]);

  if (documents.length === 0) {
    return (
      <section className="rounded-xl border border-dashed border-border bg-card/50 p-5">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-sm font-medium">Knowledge</span>
        </div>
        <p className="text-sm text-muted-foreground">
          Upload company context to make your apps smarter.{" "}
          <a href="#/documents" className="underline underline-offset-2 hover:text-foreground">
            Go to Knowledge
          </a>
        </p>
      </section>
    );
  }

  return (
    <section>
      <div className="flex items-center gap-2 mb-3">
        <span className="text-sm font-medium">Knowledge</span>
        <span className="text-xs text-muted-foreground">{documents.length} docs</span>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-1 px-1" style={{ scrollbarWidth: "thin" }}>
        {documents.map((doc) => (
          <a
            key={doc.id}
            href="#/documents"
            className="shrink-0 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 hover:ring-1 hover:ring-foreground/20 transition-all text-sm"
          >
            <span className="font-medium truncate max-w-[160px]">{doc.name}</span>
            <Badge variant="outline" className="text-[10px] shrink-0">
              {docTypeBadge(doc.name)}
            </Badge>
            {doc.folder_id ? (
              <span className="text-[10px] text-muted-foreground shrink-0">
                {folderMap.get(doc.folder_id) ?? "folder"}
              </span>
            ) : (
              <span className="text-[10px] text-muted-foreground shrink-0">Workspace</span>
            )}
          </a>
        ))}
        <a
          href="#/documents"
          className="shrink-0 flex items-center gap-1 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors"
        >
          + Upload
        </a>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. Apps Grid
// ---------------------------------------------------------------------------

function AppsGrid({
  apps,
  folders,
  documents,
}: {
  apps: AppSummary[];
  folders: FolderSummary[];
  documents: DocumentSummary[];
}) {
  const folderMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of folders) m.set(f.id, f.name);
    return m;
  }, [folders]);

  // Count docs per folder for knowledge indicator
  const docCountByFolder = useMemo(() => {
    const m = new Map<string | null, number>();
    for (const d of documents) {
      const key = d.folder_id ?? null;
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  }, [documents]);

  const workspaceDocCount = docCountByFolder.get(null) ?? 0;

  if (apps.length === 0) {
    return (
      <section className="rounded-xl border border-dashed border-border bg-card/50 p-5">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-sm font-medium">Apps</span>
        </div>
        <p className="text-sm text-muted-foreground">
          Deploy your first app to see it here.{" "}
          <a href="#/marketplace" className="underline underline-offset-2 hover:text-foreground">
            Go to Marketplace
          </a>
        </p>
      </section>
    );
  }

  // Group by folder
  const grouped = new Map<string | null, AppSummary[]>();
  for (const app of apps) {
    const key = app.folder_id ?? null;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(app);
  }

  const folderSections = folders
    .filter((f) => grouped.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, apps: grouped.get(f.id)! }));

  const ungrouped = grouped.get(null) ?? [];

  return (
    <section>
      <div className="flex items-center gap-2 mb-4">
        <span className="text-sm font-medium">Apps</span>
        <span className="text-xs text-muted-foreground">{apps.length} deployed</span>
      </div>
      <div className="space-y-6">
        {folderSections.map((section) => (
          <div key={section.id}>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-1.5">
              <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              {section.name}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {section.apps.map((app) => (
                <EngineAppCard
                  key={app.id}
                  app={app}
                  folderName={null}
                  knowledgeDocs={
                    (docCountByFolder.get(section.id) ?? 0) + workspaceDocCount
                  }
                />
              ))}
            </div>
          </div>
        ))}
        {ungrouped.length > 0 && (
          <div>
            {folderSections.length > 0 && (
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">
                Ungrouped
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {ungrouped.map((app) => (
                <EngineAppCard
                  key={app.id}
                  app={app}
                  folderName={folderMap.get(app.folder_id ?? "") ?? null}
                  knowledgeDocs={workspaceDocCount}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function EngineAppCard({
  app,
  folderName,
  knowledgeDocs,
}: {
  app: AppSummary;
  folderName: string | null;
  knowledgeDocs: number;
}) {
  const actions = Object.keys(app.manifest.actions);
  const hasSchedule = app.schedule && app.schedule_enabled;
  const hasKnowledge = app.manifest.knowledge_enabled && knowledgeDocs > 0;

  return (
    <a
      href={`#/apps/${app.id}`}
      className="block rounded-xl border border-border bg-card p-4 hover:ring-1 hover:ring-foreground/20 transition-all"
    >
      {/* Title row */}
      <div className="flex items-center gap-2 mb-2">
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
        <span className="font-medium text-sm truncate">{app.name}</span>
      </div>

      {/* Actions */}
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {actions.map((a) => (
            <Badge key={a} variant="outline" className="text-[10px]">
              {a}
            </Badge>
          ))}
        </div>
      )}

      {/* Meta row */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {hasSchedule && (
          <span title={app.schedule!}>
            <span className="mr-0.5">&#128340;</span>
            {humanCron(app.schedule!)}
          </span>
        )}
        {hasKnowledge && (
          <span>
            <span className="mr-0.5">&#128196;</span>
            {knowledgeDocs} doc{knowledgeDocs !== 1 ? "s" : ""}
          </span>
        )}
        {folderName && (
          <span className="truncate max-w-[100px]">
            <span className="mr-0.5">&#128193;</span>
            {folderName}
          </span>
        )}
      </div>

      {/* Labels */}
      {(app.labels ?? []).length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {app.labels.map((label) => (
            <span
              key={label}
              className="inline-flex items-center h-4 px-1.5 rounded-full text-[10px] font-medium bg-secondary text-secondary-foreground"
            >
              {label}
            </span>
          ))}
        </div>
      )}

      {/* Last run */}
      <p className="text-[11px] text-muted-foreground mt-2">
        {app.updated_at ? timeAgo(app.updated_at) : "never run"}
      </p>
    </a>
  );
}

// ---------------------------------------------------------------------------
// 4. Workflows Section
// ---------------------------------------------------------------------------

function WorkflowsSection({
  workflows,
  apps,
}: {
  workflows: Workflow[];
  apps: AppSummary[];
}) {
  const appMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of apps) m.set(a.id, a.name);
    return m;
  }, [apps]);

  if (workflows.length === 0) {
    return (
      <section className="rounded-xl border border-dashed border-border bg-card/50 p-5">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-sm font-medium">Workflows</span>
        </div>
        <p className="text-sm text-muted-foreground">
          No workflows yet. Create one to chain apps together.{" "}
          <a href="#/workflows" className="underline underline-offset-2 hover:text-foreground">
            Create a workflow
          </a>
        </p>
      </section>
    );
  }

  return (
    <section>
      <div className="flex items-center gap-2 mb-4">
        <span className="text-sm font-medium">Workflows</span>
        <span className="text-xs text-muted-foreground">{workflows.length}</span>
      </div>
      <div className="space-y-4">
        {workflows.map((wf) => (
          <WorkflowDiagram key={wf.id} workflow={wf} appMap={appMap} />
        ))}
      </div>
    </section>
  );
}

function stepLabel(step: WorkflowStep, appMap: Map<string, string>): string {
  switch (step.type) {
    case "app-call": {
      const appName = step.app_id ? appMap.get(step.app_id) ?? "App" : step.app_slug_or_hint ?? "App";
      return step.action ? `${appName} / ${step.action}` : appName;
    }
    case "human-approval":
      return step.name || "Human Approval";
    case "http":
      return step.name || `HTTP ${step.method ?? "GET"}`;
    case "transform":
      return step.name || "Transform";
  }
}

function stepIcon(step: WorkflowStep): string {
  switch (step.type) {
    case "human-approval": return "\u{1F464}";
    case "http": return "\u{1F310}";
    case "transform": return "\u{2699}";
    case "app-call": return "\u{25B6}";
  }
}

function WorkflowDiagram({
  workflow,
  appMap,
}: {
  workflow: Workflow;
  appMap: Map<string, string>;
}) {
  return (
    <a
      href="#/workflows"
      className="block rounded-xl border border-border bg-card p-4 hover:ring-1 hover:ring-foreground/20 transition-all"
    >
      <p className="text-sm font-medium mb-3">{workflow.name}</p>
      {workflow.description && (
        <p className="text-xs text-muted-foreground mb-3">{workflow.description}</p>
      )}

      {/* Horizontal flow on desktop, vertical on mobile */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-0 overflow-x-auto pb-1">
        {workflow.steps.map((step, i) => (
          <div key={step.id} className="flex items-center gap-0 shrink-0">
            {/* Step box */}
            <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs">
              <span>{stepIcon(step)}</span>
              <span className="truncate max-w-[180px]">{stepLabel(step, appMap)}</span>
            </div>
            {/* Arrow (not after last step) */}
            {i < workflow.steps.length - 1 && (
              <>
                {/* Desktop: horizontal arrow */}
                <svg
                  className="hidden sm:block shrink-0"
                  width="32"
                  height="16"
                  viewBox="0 0 32 16"
                  fill="none"
                >
                  <line x1="0" y1="8" x2="24" y2="8" stroke="currentColor" strokeWidth="1.5" className="text-border" />
                  <polyline points="20,4 26,8 20,12" stroke="currentColor" strokeWidth="1.5" fill="none" className="text-muted-foreground" />
                </svg>
                {/* Mobile: vertical arrow */}
                <svg
                  className="block sm:hidden self-center mx-auto"
                  width="16"
                  height="24"
                  viewBox="0 0 16 24"
                  fill="none"
                >
                  <line x1="8" y1="0" x2="8" y2="18" stroke="currentColor" strokeWidth="1.5" className="text-border" />
                  <polyline points="4,14 8,20 12,14" stroke="currentColor" strokeWidth="1.5" fill="none" className="text-muted-foreground" />
                </svg>
              </>
            )}
          </div>
        ))}
      </div>
      {workflow.steps.length === 0 && (
        <p className="text-xs text-muted-foreground">No steps defined.</p>
      )}
    </a>
  );
}

// ---------------------------------------------------------------------------
// 5. Infrastructure Bar
// ---------------------------------------------------------------------------

function InfraBar({
  secrets,
  connections,
  apps,
}: {
  secrets: SecretSummary[];
  connections: OAuthConnection[];
  apps: AppSummary[];
}) {
  const hasSecrets = secrets.length > 0;
  const hasConnections = connections.length > 0;

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
        {/* Secrets */}
        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1.5">
            Secrets
          </p>
          {hasSecrets ? (
            <div className="flex flex-wrap gap-1.5">
              <span className="text-xs text-muted-foreground mr-1">{secrets.length}</span>
              {secrets.slice(0, 6).map((s) => (
                <Badge key={s.id} variant="outline" className="text-[10px]">
                  {s.name}
                </Badge>
              ))}
              {secrets.length > 6 && (
                <span className="text-[10px] text-muted-foreground">
                  +{secrets.length - 6} more
                </span>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No secrets.{" "}
              <a href="#/secrets" className="underline underline-offset-2 hover:text-foreground">
                Add API keys in Settings
              </a>
            </p>
          )}
        </div>

        {/* Connections */}
        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1.5">
            Connections
          </p>
          {hasConnections ? (
            <div className="flex flex-wrap gap-1.5">
              {connections.map((c) => (
                <Badge key={c.id} variant="outline" className="text-[10px]">
                  {c.provider_name}
                  {c.account_label ? ` (${c.account_label})` : ""}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              None configured.{" "}
              <a href="#/connections" className="underline underline-offset-2 hover:text-foreground">
                Connect integrations
              </a>
            </p>
          )}
        </div>

        {/* Stats */}
        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1.5">
            Stats
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{apps.length} app{apps.length !== 1 ? "s" : ""}</span>
            <span>{apps.filter((a) => a.status === "active").length} active</span>
            <span>{apps.filter((a) => a.schedule && a.schedule_enabled).length} scheduled</span>
          </div>
        </div>
      </div>
    </section>
  );
}
