import type { AppSummary, RunRecord, SecretSummary } from "./types";

const BASE = "/api";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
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
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  health: () => req<{ ok: boolean; version: string }>("/health"),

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
    fetch(`${BASE}/apps`, { method: "POST", body: formData }).then(async (r) => {
      const text = await r.text();
      const data = text ? JSON.parse(text) : null;
      if (!r.ok)
        throw new Error(
          (data as { error?: string })?.error || `HTTP ${r.status}`,
        );
      return data as AppSummary;
    }),
  deleteApp: (id: string) =>
    req<{ ok: true }>(`/apps/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // runs
  runAction: (
    appId: string,
    body: { action?: string; inputs: Record<string, unknown> },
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

  // secrets
  listSecrets: () => req<SecretSummary[]>("/secrets"),
  setSecret: (name: string, value: string) =>
    req<{ name: string; ok: true }>("/secrets", {
      method: "POST",
      body: JSON.stringify({ name, value }),
    }),
  deleteSecret: (name: string) =>
    req<{ ok: true }>(`/secrets/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
};
