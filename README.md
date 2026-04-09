# Floom Docker

Self-hosted platform that turns Python or Node.js scripts into containerized apps with auto-generated UIs, APIs, and MCP endpoints. Runs on a single Docker host. No external services.

Live demo: [https://docker.floom.dev](https://docker.floom.dev)

## Quick Start

```bash
git clone https://github.com/floomhq/floom-docker.git
cd floom-docker
echo "AUTH_PASSWORD=your-secret-password" > .env
docker compose up -d --build
```

Open `http://localhost:3000`. Log in with your password. Deploy your first app from the dashboard or via curl.

## Features

- **Python and Node.js runtimes** -- deploy `app.py` or `app.ts` / `app.js` with per-runtime dependency management
- **Auto-generated UI from a manifest** -- 8 input types (`text`, `textarea`, `url`, `number`, `enum`, `boolean`, `date`, `file`) rendered as a form, plus smart file parsing that converts uploaded CSV, HTML, PDF, JSON, TXT, and MD into structured `json` or plain `text` before your code sees them
- **9 output types with manifest-driven downloads** -- `text`, `json`, `markdown`, `html`, `table`, `image`, `pdf`, `number`, `file`, each rendered by the UI and downloadable in the appropriate format
- **Multi-action manifests** -- one app, multiple entry points (`generate`, `refresh`, `export`, ...), each with its own inputs and outputs
- **Real-time streaming logs during execution** -- SSE endpoint streams container stdout/stderr line by line while the run is in progress
- **Per-app and global secrets, scoped per workspace** -- stored in SQLite, injected as environment variables at runtime, never returned by the API
- **Workspaces** -- isolated environments (for example Marketing / Engineering / Sales) with their own apps, secrets, folders, documents, OAuth connections, and MCP endpoint
- **Knowledge system** -- upload documents to a workspace (MD, TXT, HTML, PDF, CSV, JSON); they are auto-injected into app runs as a `_knowledge` input when the manifest opts in
- **OAuth connections** -- pre-configured providers for Google, Slack, GitHub, Microsoft, and Notion. Admin configures `client_id` / `client_secret`; users connect their accounts; access tokens are automatically exposed to apps as `PROVIDER_ACCESS_TOKEN` environment variables
- **Public sharing with `/p/:slug` URLs** -- publish an app to an unauthenticated landing page with a conversion CTA, rate-limited to 10 runs/hour
- **Webhook triggers** -- token-authenticated trigger URLs, sync (`?wait=N`, max 30s) and async modes
- **Cron scheduling** -- visual schedule picker (not raw cron), with deduplication (skips if the previous run is still active)
- **App versioning with staging and production** -- every redeploy creates a new version that lands in staging. Promote to production in one click. Rollback to any previous version at any time.
- **Labels and folders** -- organize apps on the dashboard
- **Feedback loops** -- iterative refinement by passing the previous output plus the user's feedback back into the action for a second pass
- **MCP endpoint, workspace-scoped** -- Streamable HTTP endpoint at `/mcp/:workspaceSlug` exposing 5 tools (`floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`). Drop in to Claude Desktop, Claude Code, or Cursor.
- **Branded sign-in page** with HMAC-signed session cookies (30-day TTL). Server refuses to start without `AUTH_PASSWORD`.
- **Zero external dependencies** -- SQLite in WAL mode, Docker, and nothing else. No Postgres, no Redis, no object store.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_PASSWORD` | (required) | Shared login password. Server refuses to start without it. |
| `PUBLIC_URL` | (unset) | Public base URL of the instance. Used to build OAuth callback URIs. Set to `https://docker.example.com` in production. |
| `PORT` | `3000` | Port the server listens on inside the container |
| `HOST_PORT` | `3000` | Port published on the host |
| `HOST_BIND` | `127.0.0.1` | Host interface to bind. Use `0.0.0.0` to expose externally. |
| `BIND_HOST` | `0.0.0.0` (container) | Interface the Hono server binds to inside the container |
| `DATA_DIR` | `/data` | Where SQLite DB + app code are stored (Docker volume) |
| `RUNNER_MEMORY` | `512m` | Memory limit per run container |
| `RUNNER_CPUS` | `1` | CPU limit per run container |
| `RUNNER_TIMEOUT` | `300000` | Run timeout in ms (default 5 minutes) |
| `RUNNER_NETWORK` | `bridge` | Docker network mode for run containers |
| `BUILD_TIMEOUT` | `600000` | Docker image build timeout in ms (default 10 minutes) |

## Deploy Your First App

### Single-file Python app (JSON body)

```bash
curl -X POST http://localhost:3000/api/apps \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{
    "code": "def run(name: str):\n    return {\"greeting\": f\"Hello, {name}!\"}\n",
    "manifest": {
      "name": "Hello World",
      "description": "Simple greeter",
      "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
      "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
      "python_dependencies": [],
      "secrets_needed": [],
      "manifest_version": "1.0"
    }
  }'
```

### Multi-file app (zip upload)

```bash
curl -X POST http://localhost:3000/api/apps \
  -b "floom_session=$SESSION" \
  -F "code=@myapp.zip" \
  -F 'manifest={"name":"My App","description":"Does things","actions":{"generate":{"label":"Generate","inputs":[{"name":"topic","type":"text","label":"Topic","required":true}],"outputs":[{"name":"result","type":"markdown","label":"Result"}]}},"python_dependencies":["httpx"],"secrets_needed":["API_KEY"],"manifest_version":"2.0"}'
```

The zip must contain `app.py` (or an `app/` package) at the root for Python apps, or `app.ts` / `app.js` / `index.ts` for Node.js apps. Each action in the manifest maps to a top-level function of the same name.

### Run an app

```bash
# Get session cookie
SESSION=$(curl -s -c - http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"password":"your-secret-password"}' | grep floom_session | awk '{print $NF}')

# Run
curl -X POST http://localhost:3000/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{"action": "generate", "inputs": {"topic": "AI"}}'

# Poll for result
curl http://localhost:3000/api/apps/$APP_ID/runs/$RUN_ID \
  -b "floom_session=$SESSION"
```

Runs are async. Status transitions: `pending` -> `running` -> `success` | `error` | `timeout`.

## Manifest Format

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

### v2.0 (multi-action)

```json
{
  "name": "App Name",
  "description": "What it does",
  "runtime": "python",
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
  "knowledge_enabled": true,
  "manifest_version": "2.0"
}
```

Set `"runtime": "node"` and replace `python_dependencies` with `node_dependencies` (an object of `package: version` pairs) for Node.js apps.

### Input Types

| Type | Renders as | Code receives |
|------|-----------|----------------|
| `text` | Text input | `str` |
| `textarea` | Multi-line text area | `str` |
| `url` | URL input | `str` |
| `number` | Number input | `int` or `float` |
| `enum` | Dropdown (requires `options` array) | `str` |
| `boolean` | Checkbox | `bool` |
| `date` | Date picker | `str` (ISO format) |
| `file` | File upload | `str` (base64), or parsed JSON / text when `parse_to` is set |

File inputs support `parse_to: "json"` or `parse_to: "text"` to have the server convert uploaded CSV, HTML, PDF, JSON, TXT, or MD files into structured data before your code runs. See [docs/writing-apps.md](docs/writing-apps.md) for details.

### Output Types

| Type | Rendered as | Download |
|------|------------|----------|
| `text` | Plain text block | .txt |
| `json` | Syntax-highlighted JSON | .json |
| `markdown` | Rendered Markdown | .md |
| `html` | Rendered HTML | .html |
| `table` | Data table | .csv |
| `image` | Inline image | .png / .jpg |
| `pdf` | PDF viewer | .pdf |
| `number` | Large formatted number | -- |
| `file` | Download link | original format |

## Workspaces

Workspaces are isolated environments inside a single Floom instance. Each workspace has its own apps, folders, secrets, documents, OAuth connections, and MCP endpoint. A typical setup might have one workspace per team: Marketing, Engineering, Sales.

- Create: `POST /api/workspaces` with `{"name": "Marketing"}`
- List: `GET /api/workspaces`
- Switch (sets a `floom_workspace` cookie used by subsequent API calls): `POST /api/workspaces/:id/switch`
- Rename / change icon: `PATCH /api/workspaces/:id`
- Delete: `DELETE /api/workspaces/:id` (apps, folders, secrets, and documents move to the default workspace)

Everything in the dashboard is scoped to the currently active workspace. Secrets with the same name can exist in different workspaces without colliding. The MCP endpoint at `/mcp/:workspaceSlug` is workspace-scoped, so an AI agent wired to Marketing only sees Marketing apps.

The default workspace (`ws_default`, slug `default`) always exists and cannot be deleted.

## Knowledge

Workspace knowledge lets you upload documents that get auto-injected into app runs as context. Good for company docs, brand voice guidelines, product specs, or any reference material that multiple apps should share.

- Upload: `POST /api/documents` (multipart, `file` field). Accepts MD, TXT, HTML, PDF, CSV, and JSON up to 10 MB each.
- List: `GET /api/documents` -- returns metadata for the active workspace
- Fetch full text: `GET /api/documents/:id`
- Delete: `DELETE /api/documents/:id`

The server extracts plain text from each upload at ingest time (HTML stripped, PDF parsed with `pdf-parse`, JSON pretty-printed, CSV kept line-by-line).

To consume knowledge in an app, set `"knowledge_enabled": true` at the top level of the manifest. On every run, Floom injects a `_knowledge` input:

- Python: `def generate(topic: str, _knowledge: dict = None)` -- `_knowledge` is `{filename: raw_text, ...}`
- Node.js: `export async function generate({ topic, _knowledge }) { ... }` -- same shape

If the workspace has no documents, `_knowledge` is not injected. See [docs/writing-apps.md](docs/writing-apps.md) for a worked example.

## OAuth Connections

Floom ships with pre-configured OAuth providers: Google, Slack, GitHub, Microsoft, and Notion. The admin sets each provider's `client_id` and `client_secret` once; users then connect their own accounts on the Connections page.

**Admin setup (one-time, per provider):**

1. Create an OAuth app on the provider's developer portal.
2. Set the redirect URI to `{PUBLIC_URL}/api/oauth/callback`.
3. Configure the provider in Floom: `PATCH /api/oauth/providers/:id` with `{"client_id": "...", "client_secret": "..."}`.

`PUBLIC_URL` must be set correctly in the server env for the callback URI to match. Set it to `https://docker.example.com` in production.

**User flow:**

1. User clicks "Connect Google" on the Connections page.
2. Floom redirects to the provider's OAuth consent screen.
3. Provider redirects back to `/api/oauth/callback`; Floom exchanges the code for access + refresh tokens and stores the connection in the active workspace.

**Using tokens in apps:**

Every connected provider is exposed to all apps in that workspace as a `PROVIDER_ACCESS_TOKEN` environment variable (for example `GOOGLE_ACCESS_TOKEN`, `SLACK_ACCESS_TOKEN`, `GITHUB_ACCESS_TOKEN`). Expired tokens are skipped automatically. Per-app explicit secrets always take precedence over injected OAuth tokens with the same name.

## Feedback Loops

Feedback loops let users iteratively refine an app's output without re-running from scratch. Enable by setting `"feedback": true` on an action in the manifest.

After a successful run, the UI shows a **Refine** button. The user types feedback ("make it shorter", "more formal tone", ...). Floom re-runs the same action with two extra inputs injected automatically: `_previous_output` (JSON string of the previous run's outputs) and `_feedback` (the user's text).

Your action reads these and refines. See [docs/writing-apps.md](docs/writing-apps.md) for the Python and Node.js examples.

## API Reference

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/login` | Login with `{"password": "..."}`, sets session cookie |
| `POST` | `/api/auth/logout` | Clear session cookie |
| `GET` | `/api/auth/me` | Check auth status (200 or 401) |

### Workspaces

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/workspaces` | List workspaces with app counts |
| `POST` | `/api/workspaces` | Create workspace. Body: `{name, icon?}` |
| `PATCH` | `/api/workspaces/:id` | Rename or change icon |
| `DELETE` | `/api/workspaces/:id` | Delete (moves children to default) |
| `POST` | `/api/workspaces/:id/switch` | Set active workspace cookie |

### Apps

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy new app (JSON or multipart zip) |
| `GET` | `/api/apps` | List apps in the active workspace |
| `GET` | `/api/apps/:id` | Get app details + run count |
| `PATCH` | `/api/apps/:id` | Update metadata (labels, folder, name, description) |
| `POST` | `/api/apps/:id` | Redeploy with new code (lands in staging) |
| `DELETE` | `/api/apps/:id` | Delete app, all versions, and Docker images |

### Runs

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/run` | Run an action. Body: `{action, inputs, environment?, parent_run_id?, feedback?}` |
| `GET` | `/api/apps/:id/runs` | List runs (default limit 50, max 200) |
| `GET` | `/api/apps/:id/runs/:runId` | Get run result (poll for status) |
| `GET` | `/api/stream/:id/runs/:runId/stream` | SSE stream of real-time logs |

### Versions and Environments

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/apps/:id/versions` | List all versions |
| `POST` | `/api/apps/:id/promote` | Promote the staging version to production |
| `POST` | `/api/apps/:id/rollback` | Rollback production to version N. Body: `{"version": N}` |

Runs against staging: pass `"environment": "staging"` in the run body. Default is `production`.

### Secrets

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/secrets` | Store secret. Body: `{name, value, app_id?}`. Scoped to active workspace. |
| `GET` | `/api/secrets` | List secret names for the active workspace (values never returned). `?app_id=X` filters. |
| `DELETE` | `/api/secrets/:name` | Delete secret. `?app_id=X` for per-app secret. |

### Documents (Knowledge)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/documents` | Upload a document (multipart `file` field). Max 10 MB. |
| `GET` | `/api/documents` | List documents in the active workspace |
| `GET` | `/api/documents/:id` | Get a document with full extracted text |
| `DELETE` | `/api/documents/:id` | Delete a document |

### OAuth

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/oauth/providers` | List providers (admin view, shows configured status) |
| `PATCH` | `/api/oauth/providers/:id` | Configure `client_id` / `client_secret` |
| `GET` | `/api/oauth/:slug/connect` | Get the provider's authorize URL |
| `GET` | `/api/oauth/callback` | OAuth2 callback, exchanges code for tokens |
| `GET` | `/api/oauth/connections` | List connections in the active workspace |
| `DELETE` | `/api/oauth/connections/:id` | Disconnect an account |

### Folders

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/folders` | List folders with app counts |
| `POST` | `/api/folders` | Create folder. Body: `{"name": "..."}` |
| `PATCH` | `/api/folders/:id` | Rename folder |
| `DELETE` | `/api/folders/:id` | Delete folder (apps move to root) |

### Scheduling

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/schedule` | Set cron schedule. Body: `{schedule, action?, inputs?, enabled?}` |
| `DELETE` | `/api/apps/:id/schedule` | Disable and remove schedule |

### Public Sharing

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/publish` | Publish app, get `/p/:slug` URL |
| `POST` | `/api/apps/:id/unpublish` | Unpublish (keep slug reserved) |
| `GET` | `/api/public/:slug` | Get public app details (no auth) |
| `POST` | `/api/public/:slug/run` | Run public app (no auth, rate-limited) |
| `GET` | `/api/public/:slug/runs/:runId` | Poll public run status |

### Webhooks

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/webhook` | Enable webhook, returns token + endpoint |
| `DELETE` | `/api/apps/:id/webhook` | Disable webhook |
| `POST` | `/api/hooks/:appId/:token` | Trigger run via webhook. `?wait=N` for sync (max 30s). |
| `GET` | `/api/hooks/:appId/:token/schema` | Get app manifest via webhook token |

### MCP

| Method | Endpoint | Description |
|--------|----------|-------------|
| `*` | `/mcp/:workspaceSlug` | Workspace-scoped MCP Streamable HTTP endpoint (5 tools: `floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`) |
| `*` | `/mcp?workspace=<slug>` | Same, with workspace passed as a query param (for clients that can't include it in the path) |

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

Point different AI agents at different workspaces to keep their tool surfaces scoped.

## Self-Hosting

See [docs/self-hosting.md](docs/self-hosting.md) for a step-by-step guide to deploying on your own server with nginx and TLS.

## Architecture

```
[Browser / API client]
        |
    [nginx + TLS]
        |
    [Hono server]  ──  SQLite (floom.db)
        |                 |
    [dockerode]      /data/apps/
        |
  [Docker daemon]
        |
  ┌─────┴─────┐
  │ App image  │  python:3.12-slim OR node:22-slim + user code + deps
  │ (per app)  │  runs as isolated container with resource limits
  └────────────┘
```

- **Server**: Hono on Node.js 20, compiled from TypeScript
- **Database**: better-sqlite3 with WAL mode, auto-migrating schema
- **Execution**: Each app is a Docker image built from `python:3.12-slim` or `node:22-slim`. Runs are isolated containers with configurable memory, CPU, timeout, and network limits. Secrets and OAuth tokens are injected as env vars.
- **Frontend**: React + Vite SPA, served as static files by the Hono server
- **Auth**: Password-based login with HMAC-signed session cookies. Public routes, webhooks, and MCP are exempt from auth.

## Development

```bash
# Server (port 3000)
cd server && npm install && npm run dev

# Web (port 5173, proxies /api to 3000)
cd web && npm install && npm run dev
```

## License

MIT
