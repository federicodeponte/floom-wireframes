// Types that mirror the server's wire format. Kept in sync by hand for v0.

import type { ManifestInput } from "@/components/RunForm";
import type {
  RunStatus,
  ErrorType,
  ManifestOutput,
} from "@/components/OutputPanel";

export type { ManifestInput, ManifestOutput, RunStatus, ErrorType };

export type ActionSpec = {
  label: string;
  description?: string;
  feedback?: boolean;
  inputs: ManifestInput[];
  outputs: ManifestOutput[];
};

export type NormalizedManifest = {
  name: string;
  description: string;
  actions: Record<string, ActionSpec>;
  runtime: "python" | "node";
  python_dependencies: string[];
  node_dependencies: Record<string, string>;
  secrets_needed: string[];
  manifest_version: "1.0" | "2.0";
  knowledge_enabled?: boolean;
};

export type AppSummary = {
  id: string;
  name: string;
  description: string;
  manifest: NormalizedManifest;
  status: "active" | "deploying" | "failed";
  docker_image: string | null;
  published_slug: string | null;
  public_access: number;
  webhook_enabled?: number;
  webhook_token_prefix?: string;
  schedule: string | null;
  schedule_enabled: number;
  schedule_action: string | null;
  schedule_inputs: Record<string, unknown> | null;
  labels: string[];
  folder_id: string | null;
  current_version: number;
  staging_version: number | null;
  created_at: string;
  updated_at: string;
  run_count?: number;
};

export type FolderSummary = {
  id: string;
  name: string;
  sort_order: number;
  app_count: number;
  created_at: string;
};

export type RunRecord = {
  id: string;
  app_id: string;
  action: string;
  inputs: Record<string, unknown> | null;
  outputs: Record<string, unknown> | null;
  logs: string;
  status: RunStatus;
  error: string | null;
  error_type: ErrorType;
  duration_ms: number | null;
  started_at: string;
  finished_at: string | null;
  parent_run_id: string | null;
  feedback: string | null;
  environment?: "production" | "staging";
};

export type AppVersion = {
  id: string;
  version: number;
  change_note: string | null;
  docker_image: string;
  created_at: string;
};

export type SecretSummary = {
  id: string;
  name: string;
  app_id: string | null;
  created_at: string;
};

export type Workspace = {
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  app_count: number;
  created_at: string;
};

export type DocumentSummary = {
  id: string;
  name: string;
  content_type: string;
  file_size: number;
  created_at: string;
};

export type DocumentDetail = DocumentSummary & {
  raw_text: string;
};

export type OAuthProvider = {
  id: string;
  name: string;
  slug: string;
  icon: string;
  configured: boolean;
  scopes: string;
  auth_url: string;
  token_url: string;
  created_at: string;
};

export type OAuthConnection = {
  id: string;
  provider_slug: string;
  provider_name: string;
  provider_icon: string | null;
  account_label: string | null;
  expires_at: string | null;
  token_scopes: string | null;
  created_at: string;
};

export type FeedbackEntry = {
  id: string;
  workspace_id: string | null;
  category: "bug" | "feature" | "question" | "other";
  message: string;
  email: string | null;
  page_url: string | null;
  user_agent: string | null;
  status: "new" | "read" | "resolved";
  created_at: string;
};

export type BrandingSettings = {
  product_name: string;
  logo_text: string;
  logo_svg: string;
  primary_color: string;
  background_color: string;
};
