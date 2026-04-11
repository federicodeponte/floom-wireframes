import type { AppSummary, AppVersion, DocumentDetail, DocumentSummary, FolderSummary, HubEntry, KnowledgeSynthesis, OAuthConnection, OAuthProvider, RunRecord, SecretSummary, UserSummary, Workflow, WorkflowRun, WorkflowStep, Workspace } from "./types";

const BASE = "/api";

/**
 * When any API call returns 401 we assume the session is dead and reload the
 * page. App.tsx re-runs /api/auth/me on mount and renders <Login/>. Simpler
 * than threading an "auth expired" state through every component.
 */
function handleUnauthorized(): void {
  if (typeof window !== "undefined") {
    window.location.reload();
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    // Don't redirect on the auth probe itself -- App.tsx needs to see the 401.
    if (res.status === 401 && !path.startsWith("/auth/")) {
      handleUnauthorized();
    }
    const msg =
      (data as { error?: string })?.error || `HTTP ${res.status} on ${path}`;
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  health: () => req<{ ok: boolean; version: string }>("/health"),

  // auth
  login: (password: string, email?: string) =>
    req<{ ok: true; user: UserSummary }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(email ? { email, password } : { password }),
    }),
  logout: () =>
    req<{ ok: true }>("/auth/logout", {
      method: "POST",
    }),
  me: async (): Promise<{ authenticated: boolean; user?: UserSummary }> => {
    // The auth probe is expected to return 401 before login. Catching it here
    // avoids a noisy Error in the browser console on the login screen.
    try {
      return await req<{ authenticated: boolean; user?: UserSummary }>("/auth/me");
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 401) return { authenticated: false };
      throw e;
    }
  },

  // apps
  listApps: () => req<AppSummary[]>("/apps"),
  getApp: (id: string) =>
    req<AppSummary & { run_count: number }>(`/apps/${encodeURIComponent(id)}`),
  deployApp: (body: { code: string; manifest: unknown }) =>
    req<AppSummary>("/apps", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deployAppMultipart: (formData: FormData) =>
    fetch(`${BASE}/apps`, {
      method: "POST",
      body: formData,
      credentials: "include",
    }).then(async (r) => {
      const text = await r.text();
      const data = text ? JSON.parse(text) : null;
      if (!r.ok) {
        if (r.status === 401) handleUnauthorized();
        throw new Error(
          (data as { error?: string })?.error || `HTTP ${r.status}`,
        );
      }
      return data as AppSummary;
    }),
  deleteApp: (id: string) =>
    req<{ ok: true }>(`/apps/${encodeURIComponent(id)}`, { method: "DELETE" }),
  updateApp: (
    id: string,
    body: {
      labels?: string[];
      folder_id?: string | null;
      name?: string;
      description?: string;
      icon_url?: string;
    },
  ) =>
    req<AppSummary>(`/apps/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  // folders
  listFolders: () => req<FolderSummary[]>("/folders"),
  createFolder: (name: string) =>
    req<FolderSummary>("/folders", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  renameFolder: (id: string, name: string) =>
    req<{ ok: true }>(`/folders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deleteFolder: (id: string) =>
    req<{ ok: true }>(`/folders/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // runs
  runAction: (
    appId: string,
    body: { action?: string; inputs: Record<string, unknown>; parent_run_id?: string; feedback?: string; environment?: "production" | "staging" },
  ) =>
    req<RunRecord>(`/apps/${encodeURIComponent(appId)}/run`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listRuns: (appId: string) =>
    req<RunRecord[]>(`/apps/${encodeURIComponent(appId)}/runs`),
  getRun: (appId: string, runId: string) =>
    req<RunRecord>(
      `/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}`,
    ),

  // versions
  listVersions: (appId: string) =>
    req<AppVersion[]>(`/apps/${encodeURIComponent(appId)}/versions`),
  rollback: (appId: string, version: number) =>
    req<AppSummary>(`/apps/${encodeURIComponent(appId)}/rollback`, {
      method: "POST",
      body: JSON.stringify({ version }),
    }),
  promote: (appId: string) =>
    req<AppSummary>(`/apps/${encodeURIComponent(appId)}/promote`, {
      method: "POST",
    }),

  // secrets
  listSecrets: (appId?: string) =>
    req<SecretSummary[]>(
      appId ? `/secrets?app_id=${encodeURIComponent(appId)}` : "/secrets",
    ),
  setSecret: (name: string, value: string, appId?: string | null) =>
    req<{ name: string; app_id: string | null; ok: true }>("/secrets", {
      method: "POST",
      body: JSON.stringify({ name, value, app_id: appId ?? null }),
    }),
  deleteSecret: (name: string, appId?: string | null) =>
    req<{ ok: true }>(
      `/secrets/${encodeURIComponent(name)}${appId ? `?app_id=${encodeURIComponent(appId)}` : ""}`,
      { method: "DELETE" },
    ),

  // public sharing
  publishApp: (id: string) =>
    req<{ slug: string; url: string }>(
      `/apps/${encodeURIComponent(id)}/publish`,
      { method: "POST" },
    ),
  unpublishApp: (id: string) =>
    req<{ ok: true }>(`/apps/${encodeURIComponent(id)}/unpublish`, {
      method: "POST",
    }),

  // webhooks
  enableWebhook: (appId: string) =>
    req<{ token: string; prefix: string; endpoint: string }>(
      `/apps/${encodeURIComponent(appId)}/webhook`,
      { method: "POST" },
    ),
  disableWebhook: (appId: string) =>
    req<{ ok: true }>(`/apps/${encodeURIComponent(appId)}/webhook`, {
      method: "DELETE",
    }),

  // scheduling
  setSchedule: (
    appId: string,
    schedule: string,
    action: string | null,
    inputs: Record<string, unknown> | null,
    enabled: boolean,
  ) =>
    req<{
      schedule: string;
      action: string | null;
      inputs: Record<string, unknown> | null;
      enabled: boolean;
    }>(`/apps/${encodeURIComponent(appId)}/schedule`, {
      method: "POST",
      body: JSON.stringify({ schedule, action, inputs, enabled }),
    }),
  removeSchedule: (appId: string) =>
    req<{ ok: true }>(`/apps/${encodeURIComponent(appId)}/schedule`, {
      method: "DELETE",
    }),

  // workspaces
  listWorkspaces: () => req<Workspace[]>("/workspaces"),
  createWorkspace: (name: string, icon?: string) =>
    req<Workspace>("/workspaces", {
      method: "POST",
      body: JSON.stringify({ name, icon }),
    }),
  renameWorkspace: (id: string, name: string, icon?: string | null) =>
    req<{ ok: true }>(`/workspaces/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name, icon }),
    }),
  deleteWorkspace: (id: string) =>
    req<{ ok: true }>(`/workspaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  switchWorkspace: (id: string) =>
    req<Workspace>(`/workspaces/${encodeURIComponent(id)}/switch`, {
      method: "POST",
    }),

  // documents (knowledge)
  listDocuments: (folderId?: string) =>
    req<DocumentSummary[]>(
      folderId ? `/documents?folder_id=${encodeURIComponent(folderId)}` : "/documents",
    ),
  getDocument: (id: string) =>
    req<DocumentDetail>(`/documents/${encodeURIComponent(id)}`),
  uploadDocument: (file: File, folderId?: string): Promise<DocumentSummary> => {
    const formData = new FormData();
    formData.append("file", file);
    if (folderId) formData.append("folder_id", folderId);
    return fetch(`${BASE}/documents`, {
      method: "POST",
      body: formData,
      credentials: "include",
    }).then(async (r) => {
      const text = await r.text();
      const data = text ? JSON.parse(text) : null;
      if (!r.ok) {
        if (r.status === 401) handleUnauthorized();
        throw new Error(
          (data as { error?: string })?.error || `HTTP ${r.status}`,
        );
      }
      return data as DocumentSummary;
    });
  },
  deleteDocument: (id: string) =>
    req<{ ok: true }>(`/documents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // Cross-document knowledge synthesis -- the "What I know about your
  // company" panel on the Documents page.
  getKnowledgeSynthesis: () =>
    req<KnowledgeSynthesis>("/documents/synthesis"),
  refreshKnowledgeSynthesis: () =>
    req<KnowledgeSynthesis>("/documents/synthesis/refresh", {
      method: "POST",
    }),

  // oauth
  listProviders: () => req<OAuthProvider[]>("/oauth/providers"),
  configureProvider: (id: string, clientId: string, clientSecret: string) =>
    req<{ ok: true }>(`/oauth/providers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    }),
  initiateOAuth: (slug: string) =>
    req<{ redirect_url: string }>(`/oauth/${encodeURIComponent(slug)}/connect`),
  listConnections: () => req<OAuthConnection[]>("/oauth/connections"),
  deleteConnection: (id: string) =>
    req<{ ok: true }>(`/oauth/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // Feedback
  submitFeedback: (data: { category: string; message: string; email?: string; page_url?: string }) =>
    req<{ ok: true; id: string }>("/feedback", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listFeedback: (status?: string) =>
    req<import("./types").FeedbackEntry[]>(
      status ? `/feedback?status=${encodeURIComponent(status)}` : "/feedback",
    ),
  feedbackUnreadCount: () =>
    req<{ count: number }>("/feedback/unread-count"),
  updateFeedbackStatus: (id: string, status: string) =>
    req<{ ok: true }>(`/feedback/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  deleteFeedback: (id: string) =>
    req<{ ok: true }>(`/feedback/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // Branding
  getBranding: () => req<import("./types").BrandingSettings>("/branding"),
  updateBranding: (data: Partial<import("./types").BrandingSettings>) =>
    req<import("./types").BrandingSettings>("/branding", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  // Hub (marketplace)
  listHub: (category?: string, sort?: string) => {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (sort) params.set("sort", sort);
    const qs = params.toString();
    return req<HubEntry[]>(qs ? `/hub?${qs}` : "/hub");
  },
  getHubEntry: (slug: string) =>
    req<HubEntry>(`/hub/${encodeURIComponent(slug)}`),
  bumpHubDeployCount: (slug: string) =>
    req<{ ok: true; deploy_count: number }>(
      `/hub/${encodeURIComponent(slug)}/deploy-count`,
      { method: "POST" },
    ),
  createHubEntry: (data: {
    slug: string;
    name: string;
    description: string;
    source_url: string;
    manifest_url: string;
    category?: string;
    author?: string;
    icon?: string;
    featured?: boolean;
  }) =>
    req<HubEntry>("/hub", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateHubEntry: (
    id: string,
    data: Partial<{
      name: string;
      description: string;
      source_url: string;
      manifest_url: string;
      category: string | null;
      author: string | null;
      icon: string | null;
      featured: boolean;
    }>,
  ) =>
    req<HubEntry>(`/hub/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  deleteHubEntry: (id: string) =>
    req<{ ok: true }>(`/hub/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Hub social (votes + comments)
  toggleHubVote: (slug: string) =>
    req<{ voted: boolean; count: number }>(`/hub/${encodeURIComponent(slug)}/vote`, { method: "POST" }),
  getHubVotes: (slug: string) =>
    req<{ count: number; voted: boolean }>(`/hub/${encodeURIComponent(slug)}/votes`),
  listHubComments: (slug: string) =>
    req<Array<{ id: string; text: string; created_at: string; is_own: boolean }>>(`/hub/${encodeURIComponent(slug)}/comments`),
  addHubComment: (slug: string, text: string) =>
    req<{ id: string; text: string; created_at: string }>(`/hub/${encodeURIComponent(slug)}/comments`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  deleteHubComment: (id: string) =>
    req<{ ok: true }>(`/hub/comments/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // App docs (auto-generated API documentation)
  getAppDocs: (id: string) =>
    req<Record<string, unknown>>(`/apps/${encodeURIComponent(id)}/docs`),

  // Clone a public app into the user's workspace
  clonePublicApp: (slug: string) =>
    req<AppSummary>(`/public/${encodeURIComponent(slug)}/clone`, { method: "POST" }),

  // GitHub import (one-click deploy from a public repo with a floom.json)
  importFromGithub: (repo: string, branch?: string) =>
    req<AppSummary>("/apps/import/github", {
      method: "POST",
      body: JSON.stringify({ repo, branch }),
    }),

  // Workflows (Phase 8)
  listWorkflows: () => req<Workflow[]>("/workflows"),
  getWorkflow: (id: string) =>
    req<Workflow>(`/workflows/${encodeURIComponent(id)}`),
  createWorkflow: (body: {
    name: string;
    description?: string;
    steps: WorkflowStep[];
  }) =>
    req<Workflow>("/workflows", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateWorkflow: (
    id: string,
    body: { name?: string; description?: string | null; steps?: WorkflowStep[] },
  ) =>
    req<Workflow>(`/workflows/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteWorkflow: (id: string) =>
    req<{ ok: true }>(`/workflows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  startWorkflowRun: (id: string, inputs: Record<string, unknown>) =>
    req<{ run_id: string }>(`/workflows/${encodeURIComponent(id)}/run`, {
      method: "POST",
      body: JSON.stringify({ inputs }),
    }),
  listWorkflowRuns: (id: string) =>
    req<WorkflowRun[]>(`/workflows/${encodeURIComponent(id)}/runs`),
  getWorkflowRun: (runId: string) =>
    req<WorkflowRun>(`/workflow-runs/${encodeURIComponent(runId)}`),
  resumeWorkflowRun: (runId: string, input: Record<string, unknown>) =>
    req<WorkflowRun>(`/workflow-runs/${encodeURIComponent(runId)}/resume`, {
      method: "POST",
      body: JSON.stringify({ input }),
    }),

  // Users
  listUsers: () => req<UserSummary[]>("/users"),
  createUser: (body: { name: string; email?: string; password: string; role?: string }) =>
    req<UserSummary>("/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateUser: (id: string, body: { name?: string; email?: string; password?: string; role?: string }) =>
    req<UserSummary>(`/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteUser: (id: string) =>
    req<{ ok: true }>(`/users/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Analytics
  getAnalytics: () => req<{
    overview: { total_runs: number; success_rate: number; avg_duration_ms: number; active_apps: number };
    runs_by_day: Array<{ date: string; success: number; error: number; timeout: number; pending: number }>;
    top_apps: Array<{ name: string; run_count: number; success_rate: number; avg_duration_ms: number | null; last_run: string }>;
    recent_errors: Array<{ app_name: string; action: string; error_type: string | null; error: string | null; started_at: string }>;
    active_schedules: Array<{ app_name: string; action: string; schedule: string; schedule_human: string; last_run_status: string | null; last_run_at: string | null }>;
  }>("/analytics"),

  // Alerts (monitoring)
  listAlerts: (params?: { level?: string; resolved?: string }) => {
    const qs = new URLSearchParams();
    if (params?.level) qs.set("level", params.level);
    if (params?.resolved !== undefined) qs.set("resolved", params.resolved);
    const query = qs.toString();
    return req<Array<{
      id: string;
      level: string;
      category: string;
      title: string;
      detail: string | null;
      app_id: string | null;
      resolved: boolean;
      created_at: string;
    }>>(query ? `/alerts?${query}` : "/alerts");
  },
  resolveAlert: (id: string) =>
    req<{ ok: true }>(`/alerts/${encodeURIComponent(id)}/resolve`, { method: "POST" }),
  dismissAlert: (id: string) =>
    req<{ ok: true }>(`/alerts/${encodeURIComponent(id)}/dismiss`, { method: "POST" }),

  // Canary (deep health check: actually dispatches a run on a known-good app)
  getCanary: () =>
    req<{
      ok: boolean | null;
      status: string;
      app_id?: string | null;
      app_name?: string | null;
      run_id?: string | null;
      duration_ms?: number | null;
      output_size?: number;
      error?: string | null;
      checked_at?: string;
      message?: string;
    }>("/monitoring/canary"),
  runCanary: () =>
    req<{
      ok: boolean;
      status: string;
      app_id: string | null;
      app_name: string | null;
      run_id: string | null;
      duration_ms: number | null;
      output_size: number;
      error: string | null;
      checked_at: string;
    }>("/monitoring/canary/run", { method: "POST" }),

  // Notifications (webhooks)
  listNotifications: () => req<Array<{ id: string; url: string; events: string[]; enabled: boolean; created_at: string }>>("/notifications"),
  createNotification: (body: { url: string; events: string[] }) =>
    req<{ id: string; url: string; events: string[]; enabled: boolean; created_at: string }>("/notifications", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteNotification: (id: string) =>
    req<{ ok: true }>(`/notifications/${encodeURIComponent(id)}`, { method: "DELETE" }),
  toggleNotification: (id: string, enabled: boolean) =>
    req<{ ok: true }>(`/notifications/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  testNotification: (id: string) =>
    req<{ ok: boolean; status?: number; error?: string }>(`/notifications/${encodeURIComponent(id)}/test`, { method: "POST" }),

  // Engine graph (visual map of the workspace's apps + user-drawn pipes)
  getEngineGraph: () =>
    req<{
      nodes: Array<{
        id: string;
        name: string;
        icon_url: string | null;
        status: string;
        position: { x: number; y: number } | null;
        last_run: { status: string; started_at: string } | null;
      }>;
      edges: Array<{
        id: string;
        source_app_id: string;
        target_app_id: string;
        label: string | null;
        created_at: string;
      }>;
    }>("/engine/graph"),
  saveEngineNodePosition: (appId: string, x: number, y: number) =>
    req<{ ok: true }>("/engine/node-position", {
      method: "POST",
      body: JSON.stringify({ app_id: appId, x, y }),
    }),
  createEngineConnection: (sourceAppId: string, targetAppId: string, label?: string) =>
    req<{
      id: string;
      source_app_id: string;
      target_app_id: string;
      label: string | null;
      created_at: string;
    }>("/engine/connection", {
      method: "POST",
      body: JSON.stringify({
        source_app_id: sourceAppId,
        target_app_id: targetAppId,
        label: label ?? null,
      }),
    }),
  deleteEngineConnection: (id: string) =>
    req<{ ok: true }>(`/engine/connection/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// Public API methods (no credentials needed)
async function publicReq<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg =
      (data as { error?: string })?.error || `HTTP ${res.status} on ${path}`;
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const publicApi = {
  getApp: (slug: string) =>
    publicReq<{
      id: string;
      name: string;
      description: string;
      manifest: { name: string; description: string; actions: Record<string, import("./types").ActionSpec>; manifest_version: string };
      status: string;
      published_slug: string;
    }>(`/public/${encodeURIComponent(slug)}`),

  runApp: (
    slug: string,
    body: { action?: string; inputs: Record<string, unknown>; parent_run_id?: string; feedback?: string },
  ) =>
    publicReq<import("./types").RunRecord>(
      `/public/${encodeURIComponent(slug)}/run`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  getRun: (slug: string, runId: string) =>
    publicReq<import("./types").RunRecord>(
      `/public/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`,
    ),

  getAppDocs: (slug: string) =>
    publicReq<Record<string, unknown>>(`/public/${encodeURIComponent(slug)}/docs`),

  cloneApp: (slug: string) =>
    fetch(`${BASE}/public/${encodeURIComponent(slug)}/clone`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    }).then(async (r) => {
      const data = await r.json();
      if (!r.ok) throw new Error((data as { error?: string })?.error || `HTTP ${r.status}`);
      return data as import("./types").AppSummary;
    }),
};
