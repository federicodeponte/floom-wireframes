# Floom Docker

Self-hosted platform that turns Python or Node.js scripts into containerized apps with auto-generated UIs, APIs, MCP endpoints, and multi-step workflows. Runs on a single Docker host. No external services.

Live instance: [https://docker.floom.dev](https://docker.floom.dev)

## Quick Start

### Option A: Docker Hub (recommended)

```bash
docker run -d -p 3000:3000 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v floom-data:/data \
  -e AUTH_PASSWORD=your-secret-password \
  floomhq/floom-docker:latest
```

### Option B: Build from source

```bash
git clone https://github.com/floomhq/floom-docker.git
cd floom-docker
echo "AUTH_PASSWORD=your-secret-password" > .env
docker compose up -d --build
```

Open `http://localhost:3000`. Log in with your password. Deploy your first app from the dashboard, via curl, from a GitHub repo, or from the built-in Marketplace.

On first boot, Floom auto-builds a live demo for every Marketplace entry in the background, so the "Run" buttons on `/#/hub` work without any manual deploy.

## Features

### Runtimes

- **Python runtime** (`python:3.12-slim`) with pip dependencies declared in `python_dependencies`
- **Node.js / TypeScript runtime** (`node:22-slim`) with npm dependencies in `node_dependencies`. TypeScript loads directly via `--experimental-strip-types`, no build step inside the container.
- **Floom SDK compat shim** -- old `from floom import app, context, save_artifact` code runs unchanged. The `@app.action` decorator becomes a no-op, `context.get_secret()` reads from `os.environ`, and `save_artifact(name, bytes)` is merged into the action's return dict.

### App lifecycle

- **Auto-generated UI from a manifest** with 8 input types and 9 output types
- **Smart input parsing** -- upload CSV, HTML, PDF, JSON, TXT, or MD files; set `parse_to: "json"` or `parse_to: "text"` on a file input to have Floom extract structured data or plain text before your code runs
- **Multi-action manifests** -- one app, multiple entry points (`generate`, `refresh`, `export`, ...), each with its own inputs and outputs
- **Versioning with staging and production** -- every redeploy creates a new version that lands in staging. Promote to production in one click. Rollback to any previous version at any time.
- **Cron scheduling** -- visual frequency picker, not raw cron, with deduplication that skips a tick if the previous run is still active
- **Real-time streaming logs** -- SSE endpoint streams container stdout/stderr line by line while the run is in progress, with a live log panel in the UI
- **Per-app and global secrets**, scoped per workspace, injected as env vars at runtime, never returned by the API
- **Feedback loops** -- set `feedback: true` on an action to enable the Refine flow. The platform re-runs the same action with `_previous_output` (JSON string) and `_feedback` (user text) injected automatically.

### Distribution

- **Marketplace** -- built-in app marketplace at `#/hub` with curated entries, category filters, search, and one-click deploy. Admin CRUD at `PATCH /api/hub/:id`. Every entry gets an auto-built live "Run" demo in the shared `hub-demos` workspace, so users can try before they deploy.
- **One-click GitHub import** -- `POST /api/apps/import/github {"repo": "user/name", "path": "subdir"}`. Works for any public repo with a `floom.json` at the repo root or a subdirectory. Imported apps keep a `source_url` pointing back at the repo.
- **Public sharing** -- publish any app at `/p/:slug`, accessible without auth, rate-limited to 10 runs/hour, with strong conversion elements on the public page
- **Webhooks** -- token-authenticated trigger URLs with HMAC-style token verification, sync (`?wait=N`, max 30s) and async modes
- **Workflow runtime** -- multi-step DAG execution with `app-call`, `http`, `transform`, and `human-approval` step types. Paused runs wait for human input at `POST /api/workflow-runs/:runId/resume`.

### Organization

- **Workspaces** -- isolated environments (Marketing, Engineering, Sales, ...) with their own apps, folders, secrets, documents, OAuth connections, and MCP endpoint. Switched via a cookie.
- **Knowledge system** -- upload documents (MD, TXT, HTML, PDF, CSV, JSON) per workspace, up to 10 MB each. When a manifest sets `knowledge_enabled: true`, all workspace documents are auto-injected into app runs as a `_knowledge` kwarg keyed by filename.
- **Labels and folders** -- organize apps on the dashboard; neutral single-color labels, folders with app counts, search, workspace switcher
- **OAuth connections (experimental)** -- pre-configured providers for Google, Slack, GitHub, Microsoft, and Notion. Admin sets `client_id` and `client_secret`; users connect accounts per workspace; access tokens are auto-exposed to every run as `PROVIDER_ACCESS_TOKEN` env vars. Requires the admin to register an OAuth app on each provider's developer portal.

### Integration

- **MCP endpoint, workspace-scoped** -- Streamable HTTP at `/mcp/:workspaceSlug` exposing 5 tools (`floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`). Drop into Claude Desktop, Claude Code, or Cursor. Point different agents at different workspaces to keep tool surfaces scoped.
- **Custom branding** -- `BRAND_NAME`, `BRAND_LOGO`, `BRAND_PRIMARY`, `BRAND_BG`, and `BRAND_LOGO_TEXT` env vars override defaults, or edit them live at `#/branding`
- **Feedback widget** -- built-in user feedback collection with categories (bug, feature, question, other), admin inbox at `#/feedback` with unread-count badge

### Safety and deployment

- **Branded sign-in page** with HMAC-signed session cookies (30-day TTL). Server refuses to start without `AUTH_PASSWORD`.
- **Docker isolation** -- every run in its own container with configurable memory, CPU, timeout, and network limits. No access to the host Docker socket or host filesystem from user code.
- **Zero external dependencies** -- SQLite in WAL mode, Docker, and nothing else. No Postgres, Redis, object store, or queue.

## Architecture

```
[Browser / API client]
        |
    [nginx + TLS]
        |
    [Hono server]  ──  SQLite (floom.db, WAL mode)
        |                 |
    [dockerode]      /data/apps/  (versioned app code)
        |
  [Docker daemon]
        |
  ┌─────┴─────┐
  │ App image │  python:3.12-slim OR node:22-slim + user code + deps
  │ (per app) │  isolated container with memory, CPU, timeout limits
  └───────────┘
```

- **Server**: Hono on Node.js 20, compiled from TypeScript
- **Database**: `better-sqlite3` with WAL mode, auto-migrating schema on startup
- **Execution**: each app is a Docker image built from `python:3.12-slim` or `node:22-slim`. Runs are isolated containers with configurable memory, CPU, timeout, and network limits. Secrets and OAuth tokens are injected as env vars.
- **Frontend**: React + Vite SPA, served as static files by the Hono server, routing via hash (`#/hub`, `#/branding`, `#/feedback`)
- **Auth**: single shared password, HMAC-signed session cookies. Public routes (`/api/public/*`, `/api/hooks/*`, `/api/hub` GETs, `/api/branding` GET, `/mcp/*`) are exempt.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `AUTH_PASSWORD` | yes | -- | Shared login password. Server refuses to start without it. |
| `PUBLIC_URL` | no | (unset) | Public base URL of the instance. Used to build OAuth callback URIs. Set to `https://docker.example.com` in production before configuring any OAuth provider. |
| `PORT` | no | `3000` | Port the Hono server listens on inside the container |
| `BIND_HOST` | no | `0.0.0.0` (container) | Interface the Hono server binds to inside the container |
| `HOST_BIND` | no | `127.0.0.1` | Host interface to publish the port on. Use `0.0.0.0` to expose externally. |
| `HOST_PORT` | no | `3000` | Port published on the host |
| `DATA_DIR` | no | `/data` | Where the SQLite database, cookie secret, and app code directories live inside the container |
| `RUNNER_MEMORY` | no | `512m` | Memory limit per run container |
| `RUNNER_CPUS` | no | `1` | CPU limit per run container |
| `RUNNER_TIMEOUT` | no | `300000` | Run timeout in milliseconds (5 minutes) |
| `RUNNER_NETWORK` | no | `bridge` | Docker network mode for run containers |
| `BUILD_TIMEOUT` | no | `600000` | Image build timeout in milliseconds (10 minutes) |
| `BRAND_NAME` | no | `Floom Docker` | Product name shown in the UI and document title |
| `BRAND_LOGO_TEXT` | no | `Floom Docker` | Wordmark text next to the logo |
| `BRAND_LOGO` | no | (unset) | Raw SVG string for a custom logo |
| `BRAND_PRIMARY` | no | `#059669` | Primary accent color |
| `BRAND_BG` | no | `#fafaf7` | Page background color |

Env vars take priority over DB-stored values. Use env vars for production, the `#/branding` admin UI for quick edits. To change the admin UI values for a one-off, edit them in the dashboard; to lock them down, set the env var and add it to `docker-compose.yml`.

## Deploy Your First App

### Python, single file, JSON body

```bash
# Log in (stores the session cookie in cookies.txt)
curl -X POST https://docker.floom.dev/api/auth/login \
  -H "Content-Type: application/json" \
  -c cookies.txt \
  -d '{"password":"your-secret-password"}'

# Deploy
curl -X POST https://docker.floom.dev/api/apps \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{
    "code": "def run(name: str):\n    return {\"greeting\": f\"Hello, {name}!\"}\n",
    "manifest": {
      "name": "Hello World",
      "description": "Simple greeter",
      "runtime": "python",
      "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
      "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
      "python_dependencies": [],
      "secrets_needed": [],
      "manifest_version": "1.0"
    }
  }'
```

### Node.js, single file, JSON body

```bash
curl -X POST https://docker.floom.dev/api/apps \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{
    "code": "export async function run({ name }) {\n  return { greeting: `Hello, ${name}!` };\n}\n",
    "manifest": {
      "name": "Hello Node",
      "description": "Simple greeter (Node)",
      "runtime": "node",
      "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
      "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
      "node_dependencies": {},
      "secrets_needed": [],
      "manifest_version": "1.0"
    }
  }'
```

### Multi-file app (zip upload)

```bash
curl -X POST https://docker.floom.dev/api/apps \
  -b cookies.txt \
  -F "code=@myapp.zip" \
  -F 'manifest={"name":"My App","description":"Does things","runtime":"python","actions":{"generate":{"label":"Generate","inputs":[{"name":"topic","type":"text","label":"Topic","required":true}],"outputs":[{"name":"result","type":"markdown","label":"Result"}]}},"python_dependencies":["httpx"],"secrets_needed":["API_KEY"],"manifest_version":"2.0"}'
```

The zip must contain `app.py` (or an `app/` package) at the root for Python apps, or `app.ts` / `app.mjs` / `app.js` / `index.ts` / `index.mjs` / `index.js` for Node.js apps. Each action in the manifest maps to a top-level function of the same name.

### Import from GitHub

```bash
curl -X POST https://docker.floom.dev/api/apps/import/github \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{"repo": "floomhq/example-app"}'
```

Works for any public GitHub repo with a `floom.json` at the root. For monorepos with multiple apps, set `"path": "apps/my-app"` to import from a subdirectory:

```bash
curl -X POST https://docker.floom.dev/api/apps/import/github \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{"repo": "floomhq/example-monorepo", "path": "apps/generator"}'
```

Imported apps keep a `source_url` pointing back at the repo. The full import (download, extract, build image) has a 10 minute timeout.

### Run an app

```bash
# Trigger a run
curl -X POST https://docker.floom.dev/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{"action": "generate", "inputs": {"topic": "AI"}}'

# Poll for the result
curl https://docker.floom.dev/api/apps/$APP_ID/runs/$RUN_ID \
  -b cookies.txt
```

Runs are async. Status transitions: `pending` → `running` → `success` | `error` | `timeout`. For live logs, open `GET /api/stream/:appId/runs/:runId/stream` as an SSE stream.

## Manifest Format

See [docs/writing-apps.md](docs/writing-apps.md) for the full spec, including knowledge injection, feedback loops, OAuth token env vars, Node runtime details, and smart file inputs.

### v1.0 (single action)

```json
{
  "name": "App Name",
  "description": "What it does",
  "runtime": "python",
  "inputs": [
    {"name": "url", "type": "url", "label": "Website URL", "required": true}
  ],
  "outputs": [
    {"name": "result", "type": "json", "label": "Result"}
  ],
  "python_dependencies": ["httpx"],
  "secrets_needed": ["API_KEY"],
  "manifest_version": "1.0"
}
```

v1.0 manifests are internally normalized to a single `run` action. `runtime` defaults to `python` when omitted.

### v2.0 (multi-action, feedback, knowledge)

```json
{
  "name": "Blog Generator",
  "description": "AI blog generation pipeline",
  "runtime": "python",
  "knowledge_enabled": true,
  "actions": {
    "generate": {
      "label": "Generate",
      "description": "Generate new content",
      "feedback": true,
      "inputs": [{"name": "topic", "type": "text", "label": "Topic", "required": true}],
      "outputs": [{"name": "content", "type": "markdown", "label": "Content"}]
    },
    "refresh": {
      "label": "Refresh",
      "inputs": [{"name": "id", "type": "text", "label": "Item ID", "required": true}],
      "outputs": [{"name": "item", "type": "json", "label": "Updated Item"}]
    }
  },
  "python_dependencies": ["google-genai>=1.0"],
  "secrets_needed": ["GEMINI_API_KEY"],
  "manifest_version": "2.0"
}
```

For Node.js apps, set `"runtime": "node"` and replace `python_dependencies` with `node_dependencies` (an object of `package: version` pairs).

### Input types

| Type | Renders as | Code receives |
|------|------------|----------------|
| `text` | Text input | `str` / `string` |
| `textarea` | Multi-line text area | `str` / `string` |
| `url` | URL input | `str` / `string` |
| `number` | Number input | `int` / `float` / `number` |
| `enum` | Dropdown (requires `options` array) | `str` / `string` |
| `boolean` | Checkbox | `bool` / `boolean` |
| `date` | Date picker | `str` (ISO format) |
| `file` | File upload | `str` (base64), or parsed JSON / text when `parse_to` is set |

File inputs support `parse_to: "json"` or `parse_to: "text"` to have the server convert uploaded CSV, HTML, PDF, JSON, TXT, or MD files into structured data before your code runs.

### Output types

| Type | Rendered as | Download |
|------|------------|----------|
| `text` | Plain text block | .txt |
| `json` | Syntax-highlighted JSON | .json |
| `markdown` | Rendered Markdown | .md |
| `html` | Rendered HTML (sandboxed iframe) | .html |
| `table` | Data table with columns from keys | .csv |
| `image` | Inline image | .png / .jpg |
| `pdf` | PDF viewer | .pdf |
| `number` | Large formatted number | -- |
| `file` | Download link | original |

## API Reference

All authenticated endpoints require a valid `floom_session` cookie obtained from `POST /api/auth/login`. Public routes (`/api/public/*`, `/api/hooks/*`, `/api/health`, `GET /api/hub`, `GET /api/branding`, `/mcp/*`) do not require auth.

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/login` | Login with `{"password": "..."}`, sets `floom_session` cookie |
| `POST` | `/api/auth/logout` | Clear session cookie |
| `GET` | `/api/auth/me` | Check auth status (200 or 401) |

### Apps

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy new app (JSON body or multipart zip). Lands in staging. |
| `GET` | `/api/apps` | List apps in the active workspace |
| `GET` | `/api/apps/:id` | Get app details + run count |
| `PATCH` | `/api/apps/:id` | Update metadata (labels, folder, name, description) |
| `POST` | `/api/apps/:id` | Redeploy with new code, lands in staging |
| `DELETE` | `/api/apps/:id` | Delete app, all versions, and Docker images |
| `POST` | `/api/apps/import/github` | Import from a public GitHub repo. Body: `{repo, branch?, path?}` |
| `POST` | `/api/apps/:id/run` | Run an action. Body: `{action, inputs, environment?, parent_run_id?, feedback?}` |
| `GET` | `/api/apps/:id/runs` | List runs (default limit 50, max 200) |
| `GET` | `/api/apps/:id/runs/:runId` | Get run result (poll for status) |
| `GET` | `/api/apps/:id/versions` | List all versions |
| `POST` | `/api/apps/:id/promote` | Promote the staging version to production |
| `POST` | `/api/apps/:id/rollback` | Rollback production to version N. Body: `{"version": N}` |
| `POST` | `/api/apps/:id/publish` | Publish app, returns `/p/:slug` URL |
| `POST` | `/api/apps/:id/unpublish` | Unpublish (keeps the slug reserved) |
| `POST` | `/api/apps/:id/webhook` | Enable webhook, returns token + endpoint |
| `DELETE` | `/api/apps/:id/webhook` | Disable webhook |
| `POST` | `/api/apps/:id/schedule` | Set cron schedule. Body: `{schedule, action?, inputs?, enabled?}` |
| `DELETE` | `/api/apps/:id/schedule` | Disable and remove schedule |

Run against staging by passing `"environment": "staging"` in the run body. Default is `production`.

### Public (no auth)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/public/:slug` | Get published app details |
| `POST` | `/api/public/:slug/run` | Run a published app, rate-limited to 10 runs/hour |
| `GET` | `/api/public/:slug/runs/:runId` | Poll public run status |
| `GET` | `/api/public/:slug/runs/:runId/stream` | SSE stream for a public run |

### Webhooks (no auth, token-based)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/hooks/:appId/:token` | Trigger run via webhook token. `?wait=N` for sync (max 30s). |
| `GET` | `/api/hooks/:appId/:token/schema` | Get the app manifest via the webhook token |

### Secrets

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/secrets` | Store secret. Body: `{name, value, app_id?}`. Scoped to active workspace. |
| `GET` | `/api/secrets` | List secret names for the active workspace (values never returned). `?app_id=X` filters. |
| `DELETE` | `/api/secrets/:name` | Delete secret. `?app_id=X` for per-app secret. |

### Workspaces

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/workspaces` | List workspaces with app counts |
| `POST` | `/api/workspaces` | Create workspace. Body: `{name, icon?}` |
| `PATCH` | `/api/workspaces/:id` | Rename or change icon |
| `DELETE` | `/api/workspaces/:id` | Delete (moves children to the default workspace) |
| `POST` | `/api/workspaces/:id/switch` | Set active workspace cookie |

### Folders

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/folders` | List folders with app counts |
| `POST` | `/api/folders` | Create folder. Body: `{"name": "..."}` |
| `PATCH` | `/api/folders/:id` | Rename folder |
| `DELETE` | `/api/folders/:id` | Delete folder (apps move to root) |

### Documents (knowledge)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/documents` | Upload a document (multipart `file` field). Max 10 MB. |
| `GET` | `/api/documents` | List documents in the active workspace |
| `GET` | `/api/documents/:id` | Get a document with full extracted text |
| `DELETE` | `/api/documents/:id` | Delete a document |

### Marketplace

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/hub` | List marketplace entries. `?category=X` filter. Public, no auth. |
| `GET` | `/api/hub/:slug` | Single entry. Public. |
| `POST` | `/api/hub/:slug/deploy-count` | Increment deploy counter. Public. |
| `POST` | `/api/hub` | Create a new entry (admin). Kicks off background auto-demo build. |
| `PATCH` | `/api/hub/:id` | Update an entry (admin) |
| `DELETE` | `/api/hub/:id` | Delete an entry (admin) |
| `POST` | `/api/hub/:id/refresh-demo` | Force a fresh auto-demo rebuild (admin) |

### Workflows

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/workflows` | List workflows in the active workspace |
| `POST` | `/api/workflows` | Create workflow. Body: `{name, description?, steps}` |
| `GET` | `/api/workflows/:id` | Single workflow |
| `PATCH` | `/api/workflows/:id` | Update workflow |
| `DELETE` | `/api/workflows/:id` | Delete workflow |
| `POST` | `/api/workflows/:id/run` | Start a run. Body: `{inputs}`. Returns `{run_id}`. |
| `GET` | `/api/workflows/:id/runs` | List runs for this workflow |
| `GET` | `/api/workflow-runs/:runId` | Single run with state and current step |
| `POST` | `/api/workflow-runs/:runId/resume` | Resume a paused run. Body: `{input}`. Only valid if status is `paused`. |

Step types: `app-call`, `http`, `transform`, `human-approval`. A `human-approval` step pauses the run with a `pause_reason`; call resume with the approval payload to continue.

### OAuth (experimental)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/oauth/providers` | List providers (admin view, shows configured status) |
| `PATCH` | `/api/oauth/providers/:id` | Configure `client_id` / `client_secret` |
| `GET` | `/api/oauth/:slug/connect` | Get the provider's authorize URL |
| `GET` | `/api/oauth/callback` | OAuth2 callback, exchanges code for tokens |
| `GET` | `/api/oauth/connections` | List connections in the active workspace |
| `DELETE` | `/api/oauth/connections/:id` | Disconnect an account |

### Feedback

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/feedback` | Submit feedback. Body: `{category, message, email?, page_url?}`. Category is one of `bug`, `feature`, `question`, `other`. |
| `GET` | `/api/feedback` | List all feedback (`?status=new|read|resolved`) |
| `GET` | `/api/feedback/unread-count` | Unread count for the nav badge |
| `PATCH` | `/api/feedback/:id` | Update status |
| `DELETE` | `/api/feedback/:id` | Delete an entry |

### Branding

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/branding` | Current branding settings (public, used by the login page) |
| `PATCH` | `/api/branding` | Update branding (admin). Fields: `product_name`, `logo_text`, `logo_svg`, `primary_color`, `background_color` |

### Streaming

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/stream/:appId/runs/:runId/stream` | SSE stream of live container logs while the run is in progress |

### MCP

| Method | Endpoint | Description |
|--------|----------|-------------|
| `*` | `/mcp` | Unscoped MCP endpoint (uses default workspace or `?workspace=slug` query) |
| `*` | `/mcp/:workspaceSlug` | Workspace-scoped MCP Streamable HTTP endpoint. Tools: `floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`. |

### Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Returns `{"ok": true, "service": "floom-docker", "version": "0.0.1"}` |

## MCP Integration

Floom Docker exposes a workspace-scoped MCP endpoint at `/mcp/:workspaceSlug` with 5 tools: `floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`. AI agents can deploy apps, run them, and read results in a specific workspace.

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "floom-marketing": {
      "url": "https://docker.floom.dev/mcp/marketing"
    }
  }
}
```

### Claude Code

Add to `.claude/settings.json`:

```json
{
  "mcpServers": {
    "floom-marketing": {
      "url": "https://docker.floom.dev/mcp/marketing"
    }
  }
}
```

### Cursor

Add to MCP settings:

```json
{
  "mcpServers": {
    "floom-marketing": {
      "url": "https://docker.floom.dev/mcp/marketing"
    }
  }
}
```

Point different AI agents at different workspaces to keep their tool surfaces scoped. Use the default workspace slug (`default`) for a global view.

## Self-Hosting

See [docs/self-hosting.md](docs/self-hosting.md) for the full guide: nginx + TLS, environment variables, DNS setup, backup and restore, and the Caddy alternative.

## Operations

### Never use `docker image prune -a` on a floom-docker host

Every user app is stored as a `floom-app-<id>:v<n>` image. Those images only have a running container for the seconds that a single run takes, so between runs Docker considers them "unused" and `docker image prune -a` will wipe them all in one shot. On 2026-04-10 this wiped 32 user app images in production; detection took ~18 hours because the shallow health check still returned 200 (dispatch succeeds before the container-create failure).

**Safe alternatives:**

- `docker image prune` (no `-a`) removes only dangling layers, never tagged images.
- `scripts/safe-docker-cleanup.sh` wraps the common cleanup modes and refuses `-a` / `system prune` / `builder prune` while floom-app-* images exist:
  ```bash
  ./scripts/safe-docker-cleanup.sh dangling    # dangling images only
  ./scripts/safe-docker-cleanup.sh all-safe    # dangling + stopped containers + networks
  ./scripts/safe-docker-cleanup.sh status      # show counts
  ```

### Auto-heal on boot

The server runs `healMissingAppImages()` asynchronously on every start (see `server/src/services/image-heal.ts` and the `setImmediate` block in `server/src/index.ts`). It:

1. Queries every active app with a non-null `docker_image`.
2. Checks each image with dockerode `image.inspect()`; missing ones surface as 404.
3. Rebuilds from the on-disk `code_path` (always persisted under `/data/apps/<id>/v<n>/`); falls back to re-importing from `source_url` via the GitHub import service.
4. Rate-limits to 3 concurrent builds so we don't thrash the daemon and disk.
5. Logs every heal attempt; emits a `{ checked, missing, healed, failed, skipped }` summary.

### Deep health check

`GET /api/health/deep` actually dispatches a run on a canary app and waits up to 30 seconds. It returns 200 only if dispatch succeeds AND the container exits 0 AND emits at least 20 bytes of output. Cached for 5 minutes. The result is also surfaced on the shallow `/api/health` response so existing monitoring picks it up for free.

Pick a specific canary app via `HEALTH_CANARY_APP_ID=<app_id>` in `.env`, otherwise the server auto-picks the simplest active app with no required file inputs or secrets.

If the canary finds its own image missing, it heals it before running, so the first deep health check after an image wipe is self-fixing for the canary.

The Monitoring page (`/monitoring` in the SPA) renders the canary result as a pass/fail light with a "Run now" button wired to `POST /api/monitoring/canary/run`.

### Recovering from an accidental image wipe

If every (or any) app image gets deleted and you need a hot fix without restarting the server:

```bash
cd /opt/floom-docker
AUTH_PASSWORD=... npm --prefix server run rebuild:apps -- \
  --base http://localhost:3150 \
  --password "$AUTH_PASSWORD"
```

This hits `POST /api/monitoring/heal-images` and runs `healMissingAppImages()` inside the already-running server process. Then verify:

```bash
curl -sSL "http://localhost:3150/api/health/deep?force=1" | jq   # deep health
AUTH_PASSWORD=... npm --prefix server run audit:runs -- \         # actually run every app
  --base http://localhost:3150
```

## Development

```bash
# Server (port 3000)
cd server && npm install && npm run dev

# Web (port 5173, proxies /api to 3000)
cd web && npm install && npm run dev
```

## License

MIT
