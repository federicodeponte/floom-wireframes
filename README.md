# Floom Docker

Self-hosted platform that turns Python scripts into containerized apps with auto-generated UIs, APIs, and MCP endpoints.

## Quick Start

```bash
git clone https://github.com/floomhq/floom-docker.git
cd floom-docker
echo "AUTH_PASSWORD=your-secret-password" > .env
docker compose up -d --build
```

Open `http://localhost:3000`. Log in with your password. Deploy your first app from the dashboard or via curl.

## Features

- **Deploy any Python app** -- auto-generated UI + API + MCP from a manifest
- **Multi-action apps** -- one app, multiple entry points (generate, refresh, etc.)
- **9 output types** with type-appropriate rendering and downloads (text, json, markdown, html, table, image, pdf, number, file)
- **8 input types** -- text, textarea, url, number, enum, boolean, date, file
- **Real-time streaming logs** during execution via SSE
- **Per-app and global secrets** -- injected as env vars at runtime
- **Public sharing** with `/p/:slug` URLs, rate-limited to 10 runs/hour
- **Webhook triggers** with token auth, sync (`?wait=N`) and async modes
- **Cron scheduling** with deduplication (skips if previous run still active)
- **App versioning** with instant rollback to any previous version
- **Labels and folders** for organizing apps on the dashboard
- **Feedback loops** -- iterative refinement by passing previous output + feedback back to the app
- **MCP endpoint** for AI agent integration (Claude Desktop, Claude Code, Cursor)
- **Session-based auth** with password login, HMAC-signed cookies (30-day TTL)
- **SQLite database**, zero external dependencies beyond Docker

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_PASSWORD` | (required) | Shared login password. Server refuses to start without it. |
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

### Single-file app (JSON body)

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

The zip must contain `app.py` (or an `app/` package) at the root. Each action in the manifest maps to a top-level function of the same name.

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

v1.0 manifests are internally normalized to a single `run` action.

### v2.0 (multi-action)

```json
{
  "name": "App Name",
  "description": "What it does",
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

### Input Types

| Type | Renders as | Python receives |
|------|-----------|----------------|
| `text` | Text input | `str` |
| `textarea` | Multi-line text area | `str` |
| `url` | URL input | `str` |
| `number` | Number input | `int` or `float` |
| `enum` | Dropdown (requires `options` array) | `str` |
| `boolean` | Checkbox | `bool` |
| `date` | Date picker | `str` (ISO format) |
| `file` | File upload | `str` (base64 or path) |

### Output Types

| Type | Rendered as | Download |
|------|------------|----------|
| `text` | Plain text block | .txt |
| `json` | Syntax-highlighted JSON | .json |
| `markdown` | Rendered Markdown | .md |
| `html` | Rendered HTML | .html |
| `table` | Data table | .csv |
| `image` | Inline image | .png/.jpg |
| `pdf` | PDF viewer | .pdf |
| `number` | Large formatted number | -- |
| `file` | Download link | original format |

## API Reference

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/login` | Login with `{"password": "..."}`, sets session cookie |
| `POST` | `/api/auth/logout` | Clear session cookie |
| `GET` | `/api/auth/me` | Check auth status (200 or 401) |

### Apps

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy new app (JSON or multipart zip) |
| `GET` | `/api/apps` | List all apps |
| `GET` | `/api/apps/:id` | Get app details + run count |
| `PATCH` | `/api/apps/:id` | Update metadata (labels, folder, name, description) |
| `POST` | `/api/apps/:id` | Redeploy with new code (creates new version) |
| `DELETE` | `/api/apps/:id` | Delete app, all versions, and Docker images |

### Runs

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/run` | Run an action. Body: `{action, inputs, parent_run_id?, feedback?}` |
| `GET` | `/api/apps/:id/runs` | List runs (default limit 50, max 200) |
| `GET` | `/api/apps/:id/runs/:runId` | Get run result (poll for status) |
| `GET` | `/api/stream/:id/runs/:runId/stream` | SSE stream of real-time logs |

### Versions

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/apps/:id/versions` | List all versions |
| `POST` | `/api/apps/:id/rollback` | Rollback to version N. Body: `{"version": N}` |

### Secrets

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/secrets` | Store secret. Body: `{name, value, app_id?}` |
| `GET` | `/api/secrets` | List secret names (values never returned). `?app_id=X` filters. |
| `DELETE` | `/api/secrets/:name` | Delete secret. `?app_id=X` for per-app secret. |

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
| `*` | `/mcp` | MCP Streamable HTTP endpoint (5 tools: floom_list, floom_get, floom_run, floom_deploy, floom_update) |

### Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Returns `{"ok": true, "service": "floom-docker", "version": "0.0.1"}` |

## MCP Integration

Floom Docker exposes an MCP endpoint at `/mcp` with 5 tools: `floom_list`, `floom_get`, `floom_run`, `floom_deploy`, `floom_update`. AI agents can deploy apps, run them, and read results.

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "floom": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

### Claude Code

Add to `.claude/settings.json`:

```json
{
  "mcpServers": {
    "floom": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

### Cursor

Add to MCP settings:

```json
{
  "mcpServers": {
    "floom": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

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
  │ App image  │  python:3.12-slim + user code + deps
  │ (per app)  │  runs as isolated container with resource limits
  └────────────┘
```

- **Server**: Hono on Node.js 20, compiled from TypeScript
- **Database**: better-sqlite3 with WAL mode, auto-migrating schema
- **Execution**: Each app is a Docker image built from `python:3.12-slim`. Runs are isolated containers with configurable memory, CPU, timeout, and network limits. Secrets injected as env vars.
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
