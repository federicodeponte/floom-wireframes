// Shared types for manifests, apps, and runs.
// The normalized shape is v2.0 (multi-action). v1.0 manifests are normalized
// on the way in so the rest of the server only deals with one shape.

export type InputType =
  | 'text'
  | 'textarea'
  | 'url'
  | 'number'
  | 'enum'
  | 'boolean'
  | 'date'
  | 'file';

export type OutputType =
  | 'text'
  | 'json'
  | 'table'
  | 'number'
  | 'html'
  | 'markdown'
  | 'pdf'
  | 'image'
  | 'file';

export interface InputSpec {
  name: string;
  type: InputType;
  label: string;
  required?: boolean;
  default?: unknown;
  options?: string[]; // for enum
  placeholder?: string;
  description?: string;
  accept?: string;     // file extension filter, e.g. ".csv,.json,.html"
  parse_to?: 'json' | 'text'; // for file inputs: convert before passing to app
}

export interface OutputSpec {
  name: string;
  type: OutputType;
  label: string;
  description?: string;
}

export interface ActionSpec {
  label: string;
  description?: string;
  feedback?: boolean;
  inputs: InputSpec[];
  outputs: OutputSpec[];
}

// v1.0 manifest (single-action, flat inputs/outputs)
export interface ManifestV1 {
  name: string;
  description: string;
  inputs: InputSpec[];
  outputs: OutputSpec[];
  python_dependencies?: string[];
  secrets_needed?: string[];
  manifest_version: '1.0';
}

// v2.0 manifest (multi-action)
export interface ManifestV2 {
  name: string;
  description: string;
  actions: Record<string, ActionSpec>;
  python_dependencies?: string[];
  secrets_needed?: string[];
  manifest_version: '2.0';
}

export type Manifest = ManifestV1 | ManifestV2;

// Internal normalized shape -- always v2 plus metadata about which format
// the user originally sent. `originalVersion` is used so single-action v1.0
// apps still run with `action = "run"` as the default.
export interface NormalizedManifest {
  name: string;
  description: string;
  actions: Record<string, ActionSpec>;
  runtime: 'python' | 'node';
  python_dependencies: string[];
  node_dependencies: Record<string, string>;
  secrets_needed: string[];
  manifest_version: '1.0' | '2.0';
  knowledge_enabled?: boolean;
}

export interface AppRecord {
  id: string;
  name: string;
  description: string;
  manifest: string; // JSON-stringified NormalizedManifest
  status: 'active' | 'deploying' | 'failed';
  docker_image: string | null;
  code_path: string;
  current_version: number;
  staging_version: number | null;
  published_slug: string | null;
  public_access: number; // 0 or 1
  webhook_enabled: number; // 0 or 1
  webhook_token_hash: string | null;
  webhook_token_prefix: string | null;
  schedule: string | null;
  schedule_enabled: number; // 0 or 1
  schedule_action: string | null;
  schedule_inputs: string | null; // JSON string
  labels: string; // JSON array of strings, e.g. '["ai","data"]'
  folder_id: string | null;
  workspace_id: string | null;
  source_url: string | null; // GitHub URL when imported via the Hub
  icon_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface HubEntryRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  source_url: string;
  manifest_url: string;
  category: string | null;
  author: string | null;
  icon: string | null;
  featured: number; // 0 or 1
  deploy_count: number;
  created_at: string;
  // Optional live-demo URL. When set, the hub card shows a "Run" button
  // that opens this URL. Populated automatically by the hub-demo service
  // after a successful auto-deploy into the shared hub-demos workspace.
  // Empty/null = no demo available; the card falls back to "Deploy to my instance".
  try_url: string | null;
  // Points to the app auto-deployed in the shared hub-demos workspace.
  // NULL = no demo yet (never attempted, or the last attempt failed and
  // the entry is waiting to be retried).
  demo_app_id: string | null;
  // Flag for entries whose upstream repo is private. Auto-demo skips these
  // with a clear "skipped: private repo" log instead of a 404 error.
  is_private: number; // 0 or 1
}

export interface AppVersionRecord {
  id: string;
  app_id: string;
  version: number;
  code_path: string;
  docker_image: string;
  change_note: string | null;
  created_at: string;
}

export type RunStatus = 'pending' | 'running' | 'success' | 'error' | 'timeout';

export type ErrorType =
  | 'timeout'
  | 'syntax_error'
  | 'runtime_error'
  | 'missing_secret'
  | 'oom'
  | 'invalid_action'
  | 'build_error';

export type TriggeredBy = 'manual' | 'api' | 'published' | 'mcp' | 'schedule' | 'webhook';

export type Environment = 'production' | 'staging';

export interface RunRecord {
  id: string;
  app_id: string;
  action: string;
  inputs: string | null; // JSON string
  outputs: string | null; // JSON string
  logs: string;
  status: RunStatus;
  error: string | null;
  error_type: ErrorType | null;
  duration_ms: number | null;
  started_at: string;
  finished_at: string | null;
  triggered_by: TriggeredBy;
  parent_run_id: string | null;
  feedback: string | null;
  environment: Environment;
  user_id: string | null;
}

export interface FolderRecord {
  id: string;
  name: string;
  sort_order: number;
  workspace_id: string | null;
  created_at: string;
}

export interface SecretRecord {
  id: string;
  name: string;
  value: string;
  app_id: string | null; // NULL = global, else references apps(id)
  workspace_id: string | null;
  created_at: string;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  created_at: string;
}

export interface OAuthProviderRecord {
  id: string;
  name: string;
  slug: string;
  client_id: string | null;
  client_secret: string | null;
  auth_url: string;
  token_url: string;
  scopes: string;
  icon: string | null;
  created_at: string;
}

export interface OAuthConnectionRecord {
  id: string;
  workspace_id: string;
  provider_id: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: string | null;
  token_scopes: string | null;
  account_label: string | null;
  created_at: string;
}

export interface DocumentRecord {
  id: string;
  workspace_id: string;
  name: string;
  content_type: string;
  raw_text: string;
  file_size: number | null;
  folder_id: string | null;
  summary: string | null;
  created_at: string;
}

export type FeedbackCategory = 'bug' | 'feature' | 'question' | 'other';
export type FeedbackStatus = 'new' | 'read' | 'resolved';

export interface FeedbackRecord {
  id: string;
  workspace_id: string | null;
  category: FeedbackCategory;
  message: string;
  email: string | null;
  page_url: string | null;
  user_agent: string | null;
  status: FeedbackStatus;
  created_at: string;
}

export interface BrandingRecord {
  key: string;
  value: string;
  updated_at: string;
}

export interface BrandingSettings {
  product_name: string;
  logo_text: string;
  logo_svg: string;
  primary_color: string;
  background_color: string;
}

// ---------- workflows (Phase 8) ----------

// Common fields on every step.
export interface WorkflowStepBase {
  id: string;
  name: string;
  // If set, the step is skipped when the condition (post-interpolation) does
  // not evaluate truthy. A very small expression language is supported:
  // "<literal> === <literal>", "<literal> !== <literal>", or a single truthy
  // value. See evaluateCondition().
  condition?: string;
}

export interface WorkflowStepAppCall extends WorkflowStepBase {
  type: 'app-call';
  // Exactly one of these must be present. app_id takes precedence.
  app_id?: string;
  app_slug_or_hint?: string; // fuzzy match on app.name (case-insensitive contains)
  action?: string;           // defaults to 'run' or the single action on the app
  inputs?: Record<string, unknown>;
}

export interface WorkflowStepHttp extends WorkflowStepBase {
  type: 'http';
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface WorkflowStepTransform extends WorkflowStepBase {
  type: 'transform';
  // Conservative JSONPath-ish expression, NOT JS eval.
  // Examples: "step1.outputs.foo.bar", "initial.url", "step2[0].title"
  expression: string;
}

export interface WorkflowStepHumanApproval extends WorkflowStepBase {
  type: 'human-approval';
  message?: string;
  // Free-form schema hint for the UI; not validated server-side.
  input_schema?: Record<string, string>;
}

export type WorkflowStep =
  | WorkflowStepAppCall
  | WorkflowStepHttp
  | WorkflowStepTransform
  | WorkflowStepHumanApproval;

export interface WorkflowRecord {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  steps: string; // JSON-stringified WorkflowStep[]
  created_at: string;
  updated_at: string;
}

export type WorkflowRunStatus = 'pending' | 'running' | 'paused' | 'success' | 'error';

export interface WorkflowRunRecord {
  id: string;
  workflow_id: string;
  status: WorkflowRunStatus;
  current_step: number;
  state: string;              // JSON-stringified Record<string, unknown>
  pause_reason: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}
