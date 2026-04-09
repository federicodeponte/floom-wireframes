# Floom Docker -- Roadmap

## Shipped

- **App deployment** -- Deploy apps via JSON body (single file) or zip upload (multi-file)
- **Python runtime** -- Apps run on `python:3.12-slim` with pip-installed dependencies declared in `python_dependencies`
- **Node.js / TypeScript runtime** -- Apps run on `node:22-slim` with npm dependencies declared in `node_dependencies`. TypeScript loads via `--experimental-strip-types`, no build step needed inside the container.
- **Floom SDK compat shim** -- old `from floom import app, context, save_artifact` code runs unchanged on floom-docker. `@app.action` is a no-op, `context.get_secret()` reads from `os.environ`, `save_artifact` is merged into the return dict.
- **Multi-action apps** -- v2.0 manifests with multiple entry points per app (generate, refresh, etc.)
- **9 output types** -- text, json, markdown, html, table, image, pdf, number, file, each with type-appropriate rendering and downloads
- **8 input types** -- text, textarea, url, number, enum, boolean, date, file
- **Smart input parsing** -- File inputs support `parse_to: "json"` or `parse_to: "text"` to convert uploaded CSV, HTML, PDF, JSON, TXT, and MD files into structured data before they reach your code
- **Real-time streaming logs** -- SSE endpoint streams container stdout/stderr line by line during execution
- **Session-based auth** -- Password login with HMAC-signed cookies, 30-day TTL. Server refuses to start without `AUTH_PASSWORD`.
- **Branded sign-in page** -- Custom login with branding. Shared single-password auth.
- **Custom branding** -- `BRAND_NAME`, `BRAND_LOGO`, `BRAND_PRIMARY`, `BRAND_BG`, `BRAND_LOGO_TEXT` env vars, or admin UI at `#/branding`
- **App versioning** -- Each deploy creates a new version. Version history preserved. Instant rollback to any previous version.
- **Test vs production environments** -- Redeploys land in staging by default. Production keeps running the old version until you promote staging in one click. Run a specific action against staging by passing `environment: "staging"` in the run body.
- **Workspaces** -- Isolated multi-environment setup inside one instance. Each workspace has its own apps, folders, secrets, documents, OAuth connections, and MCP endpoint. Switch via a cookie. Default workspace always exists.
- **Knowledge system** -- Upload documents (MD, TXT, HTML, PDF, CSV, JSON) to a workspace, up to 10 MB each. When a manifest sets `knowledge_enabled: true`, all workspace documents are auto-injected into app runs as a `_knowledge` kwarg keyed by filename.
- **OAuth connections (experimental)** -- Pre-configured providers for Google, Slack, GitHub, Microsoft, and Notion. Admin sets `client_id` / `client_secret`; users connect accounts per workspace; access tokens auto-exposed to apps as `PROVIDER_ACCESS_TOKEN` env vars. Expired tokens skipped.
- **Feedback loops** -- Iterative refinement. Set `feedback: true` on an action; the UI shows a Refine button after a successful run; Floom re-runs with `_previous_output` (JSON string) and `_feedback` (user text) injected.
- **Feedback widget** -- Built-in user feedback collection with categories (bug, feature, question, other), admin inbox at `#/feedback` with unread badge
- **MCP endpoint** -- Streamable HTTP transport at `/mcp/:workspaceSlug` with 5 tools (`floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`). Workspace-scoped so different AI agents see different apps.
- **Cron scheduling** -- Visual schedule picker (not raw cron) with deduplication (skips if the previous run is still active)
- **Public sharing** -- Publish apps at `/p/:slug` URLs, accessible without auth, rate-limited to 10 runs/hour, with strong conversion elements
- **Webhooks** -- Token-authenticated trigger URLs with sync (`?wait=N`, max 30s) and async modes, rate-limited to 10/hour
- **Global and per-app secrets** -- Stored in SQLite, scoped per workspace, injected as env vars at runtime, never returned by the API
- **Secrets management UI** -- Manage secrets from the Settings page, not just the API
- **Labels** -- Tag apps with labels for filtering on the dashboard
- **Folders** -- Group apps into named folders with sort ordering
- **Run history** -- Every run logged with status, duration, action, inputs, outputs, trigger source, environment
- **Docker isolation** -- Each run in its own container with configurable memory, CPU, timeout, and network limits. No access to the host Docker socket or host filesystem.
- **Auto-migrating schema** -- SQLite schema updates happen automatically on startup
- **Zero external dependencies** -- SQLite in WAL mode and Docker. No Postgres, Redis, object store, or queue.
- **Marketplace** -- Public app marketplace inside every instance at `#/hub`. Curated entries with category filters, search, one-click deploy, and live "Run" demo. Auto-deploys demo apps into a shared `hub-demos` workspace on entry creation.
- **GitHub one-click import** -- `POST /api/apps/import/github` pulls `floom.json` from a public repo (root or subdirectory), downloads the archive, extracts, builds, and deploys. Imported apps keep a `source_url` back to the repo. 10 minute timeout.
- **Subdirectory imports** -- Monorepo support via `"path": "apps/my-app"` in the GitHub import body
- **Workflow runtime** -- Multi-step DAG execution with `app-call`, `http`, `transform`, and `human-approval` step types. Pause/resume and human-in-the-loop approval.
- **Live streaming logs** -- SSE endpoint at `/api/stream/:appId/runs/:runId/stream` and `/api/public/:slug/runs/:runId/stream` for real-time container output during runs

## Next

- **Custom Dockerfiles** -- Let apps ship their own Dockerfile (or declare apt packages) for cases that need system libraries beyond the base images
- **Cloud OAuth proxy** -- Make OAuth connections work for end users without requiring them to set up their own OAuth app on each provider's developer portal
- **SMTP notifications** -- Email on run failure and on scheduled run completion
- **Custom domains** -- Map a domain to a published app's `/p/:slug` page
- **Backup / restore** -- Export and import SQLite plus `/data` app files as a single archive
- **Resource monitoring** -- Container stats, disk usage, and run queue visibility in the dashboard
- **GPU workload support** -- Optional `--gpus` passthrough for apps that need CUDA (guarded behind a config flag)
- **Streaming UI improvements** -- Progressive rendering of partial results during long-running apps
- **Context layer positioning** -- Marketing site and landing page for Floom as an internal tools platform

## Out of Scope

- **Multi-user / RBAC** -- Single-tenant by design. One password, one user, workspaces for organization (not access control).
- **Postgres** -- SQLite with WAL is sufficient for single-instance use.
- **Kubernetes / Swarm** -- Runs on a single Docker host. No orchestrator.
- **Non-Python/Node runtimes** (Go, Rust, etc.) -- Use a custom Dockerfile once that feature ships.
- **AI features** (code generation, manifest generation) -- Floom runs your code, it does not write it.
- **Billing / usage limits** -- Self-hosted, no metering.
