# Floom Docker -- Roadmap

## Principles

1. **API-first.** Every feature is an API endpoint. The UI is a thin client that calls the API. No UI-only features, ever.
2. **No auth in v0.** Single-user, runs on your machine. Binds to `127.0.0.1` by default (safe). Auth comes when there's a reason (remote access, multi-user).
3. **Secrets from day one.** Most useful apps need API keys. A deploy system without secrets is a toy. Plain-text storage in SQLite for v0 (encryption comes with auth in v2).
4. **Docker for execution.** Dependencies are installed at build time (Docker image), not at runtime. Any pip package just works.
5. **Manifest-driven UI.** The manifest defines actions, inputs, and outputs. The UI auto-generates from it. Compatible with cloud Floom manifests (single-action apps use `run()` as before).
6. **Multi-action apps.** An app can expose multiple actions (e.g. `generate`, `refresh`). Each action has its own inputs, outputs, and becomes its own form + API endpoint. Single-action apps still work with just `run()`.
7. **Ship fast, iterate.** Each version is usable on its own. No half-built features across versions.

---

## v0 -- Working Prototype

**Goal:** Deploy OpenBlog (scailetech/openblog), run it, see the output. End-to-end.

**Test case:** OpenBlog is a multi-file Python pipeline with heavy deps (google-genai, httpx, pydantic), needs network access, needs GEMINI_API_KEY, has multiple actions (generate, refresh), and takes 2-5 minutes per run. If it works on floom-docker, the system handles real apps.

### What it does

- `docker run -p 3000:3000 -v /var/run/docker.sock:/var/run/docker.sock -v floom-data:/data floomhq/floom-docker`
- Open `localhost:3000`, see a dashboard (empty state)
- Deploy an app via API: `POST /api/apps` with code + manifest
- App appears on dashboard as a card
- Click app, see actions (e.g. "Generate", "Refresh") each with its own auto-generated form
- Fill form, click Run, see progress (polling), see output rendered by type
- Secrets: store secrets via API, injected as env vars at runtime
- Run history: every run is logged with status, duration, action, inputs, outputs
- Update app: `POST /api/apps/:id` to redeploy with new code (overwrites, keeps run history)

### Multi-action model

An app can expose multiple actions. Each action is a Python function with its own signature.

**Manifest (multi-action):**
```json
{
  "name": "OpenBlog",
  "description": "AI blog generation pipeline",
  "actions": {
    "generate": {
      "label": "Generate Articles",
      "description": "Generate new blog articles from keywords",
      "inputs": [
        {"name": "url", "type": "url", "label": "Website URL", "required": true},
        {"name": "keywords", "type": "textarea", "label": "Keywords (one per line)", "required": true}
      ],
      "outputs": [
        {"name": "articles", "type": "json", "label": "Generated Articles"}
      ]
    },
    "refresh": {
      "label": "Refresh Article",
      "description": "Re-check URLs and update internal links",
      "inputs": [
        {"name": "article_id", "type": "text", "label": "Article ID", "required": true}
      ],
      "outputs": [
        {"name": "article", "type": "json", "label": "Updated Article"}
      ]
    }
  },
  "python_dependencies": ["google-genai>=1.0", "httpx", "pydantic>=2.0"],
  "secrets_needed": ["GEMINI_API_KEY"],
  "manifest_version": "2.0"
}
```

**Python code:**
```python
# Each action is a top-level function
def generate(url: str, keywords: str) -> dict:
    ...
    return {"articles": [...]}

def refresh(article_id: str) -> dict:
    ...
    return {"article": {...}}
```

**Backwards compatibility:** Single-action apps still use `run()` with flat `inputs`/`outputs` in the manifest (manifest_version "1.0"). The server detects the format and handles both.

**UI:** App detail page shows action tabs (or dropdown if >3 actions). Each action has its own form and output panel.

**API:** `POST /api/apps/:id/run` takes an `action` parameter:
```bash
curl -X POST localhost:3000/api/apps/openblog/run \
  -H "Content-Type: application/json" \
  -d '{"action": "generate", "inputs": {"url": "https://example.com", "keywords": "AI\nML"}}'
```
Omitting `action` defaults to `run` (v1 compat).

### API (v0)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy new app (multipart zip, or JSON body for single-file) |
| `GET` | `/api/apps` | List all apps |
| `GET` | `/api/apps/:id` | Get app details (manifest, status, run count) |
| `POST` | `/api/apps/:id` | Update app (redeploy with new code, keeps run history) |
| `POST` | `/api/apps/:id/run` | Run an action (`{action, inputs}`) |
| `GET` | `/api/apps/:id/runs` | List run history |
| `GET` | `/api/apps/:id/runs/:runId` | Get run result (poll this for status) |
| `DELETE` | `/api/apps/:id` | Delete app (removes image + records) |
| `POST` | `/api/secrets` | Store a secret (`{name, value}`) |
| `GET` | `/api/secrets` | List secret names (values never returned) |
| `DELETE` | `/api/secrets/:name` | Delete a secret |
| `GET` | `/api/health` | Health check |

### Deploy formats

Two ways to deploy:

**1. Zip upload (multi-file apps like OpenBlog):**
```bash
curl -X POST localhost:3000/api/apps \
  -F "code=@openblog.zip" \
  -F 'manifest={...}'
```

**2. JSON body (single-file apps):**
```bash
curl -X POST localhost:3000/api/apps \
  -H "Content-Type: application/json" \
  -d '{"code": "def run(url: str):\n  ...", "manifest": {...}}'
```

### Execution flow (v0)

1. User deploys app via `POST /api/apps`
2. Server validates manifest, stores files in `/data/apps/{id}/`
3. Server builds Docker image: `python:3.11-slim` base, copies code, `pip install` deps
4. Image tagged `floom-app-{id}:latest`
5. App record created in SQLite (status: active)
6. User hits `POST /api/apps/{id}/run` with `{action, inputs}`
7. Server creates run record (status: pending)
8. Server spawns container: resource limits, secrets as env vars, action + inputs as JSON arg
9. Container runs the action function, prints JSON output to stdout
10. Server captures output, updates run record (status: success/error, duration, outputs)

**Network policy:** Default `RUNNER_NETWORK=bridge` (apps can reach the internet). Apps that call external APIs (Gemini, OpenAI, etc.) need this. Configurable per-container.

**Polling:** UI polls `GET /api/apps/:id/runs/:runId` every 2 seconds. Status goes `pending` -> `running` -> `success`/`error`/`timeout`. UI shows a progress indicator while `pending` or `running`.

### Error handling (v0)

Every error the user might hit, with how it surfaces:

| Scenario | Detection | User sees |
|----------|-----------|-----------|
| Bad manifest JSON | Validation at deploy | 400 + specific field error |
| Missing Python deps (pip install fails) | Docker build fails | 400 + pip error output |
| Python syntax error | Container exits non-zero | Run status: `error`, error_type: `syntax_error`, logs show traceback |
| Runtime exception | Container exits non-zero | Run status: `error`, error_type: `runtime_error`, logs show traceback |
| Missing secret (KeyError on os.environ) | Container exits non-zero | Run status: `error`, error_type: `missing_secret`, hint: "Add secret X in Settings" |
| Timeout (>5 min default) | dockerode timeout | Run status: `timeout`, container killed |
| Container OOM | Docker OOM killer | Run status: `error`, error_type: `oom`, hint: "Increase RUNNER_MEMORY" |
| Docker build hangs | Build timeout (10 min) | Deploy fails, 500 + "Build timed out" |
| Action not found | Server checks manifest | 400 + "Action 'foo' not found. Available: generate, refresh" |

### UI pages (v0)

- **`/`** -- Dashboard: card grid of apps, empty state with deploy instructions
- **`/apps/:id`** -- App detail: action selector (tabs or dropdown), auto-generated form per action, run button, progress indicator, output panel (rendered by type), run history list below

### What v0 does NOT have

- No auth (binds to 127.0.0.1, safe by default)
- No versioning (update overwrites, no rollback)
- No scheduling
- No MCP
- No public sharing
- No webhooks
- No folders
- No templates gallery

### Tech stack (v0)

```
Server:     Hono (Node.js 20)
Database:   better-sqlite3
Docker:     dockerode
Upload:     multer (multipart zip handling)
Frontend:   React + Vite (served as static files by Hono)
Container:  node:20-alpine + docker-cli
```

### Build order (v0)

Interleaved backend + frontend so you see results early:

1. Scaffold: `npm init`, install deps, project structure
2. SQLite schema: `apps`, `runs`, `secrets` tables
3. `POST /api/apps` -- receive code + manifest, validate, extract, build Docker image
4. `GET /api/apps` + `GET /api/apps/:id`
5. **React SPA scaffold** -- dashboard with empty state, wired to `GET /api/apps`
6. `POST /api/secrets` + `GET /api/secrets` + `DELETE /api/secrets/:name`
7. `POST /api/apps/:id/run` -- spawn container with action routing, capture output
8. `GET /api/apps/:id/runs` + `GET /api/apps/:id/runs/:runId`
9. **App detail page** -- action tabs, auto-generated form, output panel, polling, run history
10. `POST /api/apps/:id` (update) + `DELETE /api/apps/:id`
11. `GET /api/health`
12. Dockerfile + docker-compose.yml
13. **Integration test: deploy OpenBlog, run generate + refresh, verify outputs**

### Definition of done (v0)

- [ ] `docker compose up` starts the server on 127.0.0.1:3000
- [ ] Deploy OpenBlog (multi-file zip + multi-action manifest) via curl
- [ ] OpenBlog appears on dashboard
- [ ] Run "generate" action via UI with a URL + keywords, output displays after polling
- [ ] Run "refresh" action via UI, output displays
- [ ] Secrets injected at runtime (GEMINI_API_KEY works)
- [ ] Run history shows past runs with status, duration, action name
- [ ] Update app via API (new code), keeps run history
- [ ] Delete app removes everything (image, files, records)
- [ ] Error cases surface clearly: bad manifest, missing secret, syntax error, timeout

---

## v1 -- Real Tool

**Goal:** Versioning, MCP, scheduling. You can rely on this daily and connect AI agents to it.

### New features

- **App versioning:** Each deploy creates a new version (immutable). Version history visible. Rollback to any previous version. Old Docker images kept.
- **Update flow:** `POST /api/apps/:id/update` deploys new code as next version, previous version preserved.
- **MCP endpoint:** `http://localhost:3000/mcp` exposes apps as MCP tools. Claude, Cursor, Windsurf can deploy and run apps via MCP. Each app action becomes an MCP tool.
- **Cron scheduling:** Set a cron expression + default inputs per action. Runs automatically. Enable/disable toggle.
- **Labels/tags:** Attach labels to apps for filtering on dashboard.
- **Search + filter:** Search apps by name/description, filter by label.

### New API endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/update` | Deploy new version (keeps previous) |
| `POST` | `/api/apps/:id/rollback` | Rollback to previous version |
| `GET` | `/api/apps/:id/versions` | List version history |
| `GET` | `/mcp` | MCP endpoint (SSE transport) |

### MCP tools exposed

| Tool | Description |
|------|-------------|
| `floom_deploy` | Deploy a new app (code + manifest) |
| `floom_run` | Run an app action |
| `floom_list` | List all apps with their actions |
| `floom_get` | Get app details + latest run |
| `floom_update` | Deploy new version of an app |

### New UI

- **Versions tab** on app detail: version list with rollback buttons
- **Schedule config** in app settings: cron input, toggle, default inputs per action
- **Label chips** on dashboard cards, filter bar
- **MCP config page:** Connection snippets for Claude Desktop / Claude Code / Cursor

### Definition of done (v1)

- [ ] Deploy v2 of an app, both versions stored, v2 active
- [ ] Rollback to v1, app runs v1 code
- [ ] MCP endpoint works from Claude Desktop (deploy + run an app)
- [ ] Cron schedule triggers runs automatically
- [ ] Labels filter apps on dashboard

---

## v2 -- Shareable

**Goal:** Other people can use your apps. Auth protects when needed.

### New features

- **API key auth:** Generate API keys for programmatic access. Optional (off by default for local, enable via env var for remote/shared).
- **Public sharing:** Toggle an app as public. Generates a `/p/:slug` URL anyone can access. Optional email restriction.
- **Webhooks:** Enable webhook per app action. Token-based trigger URL. Sync (`?wait=N`) and async (poll) modes.
- **Settings page:** API keys, secrets management UI, password (when auth enabled), system info.

### New API endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/setup` | Set password + generate API key |
| `POST` | `/api/auth/login` | Login (returns JWT for UI session) |
| `POST` | `/api/keys` | Create API key |
| `DELETE` | `/api/keys/:id` | Revoke API key |
| `POST` | `/api/apps/:id/publish` | Publish app (public URL) |
| `POST` | `/api/apps/:id/unpublish` | Unpublish |
| `POST` | `/api/apps/:id/webhook` | Enable/regenerate webhook |
| `DELETE` | `/api/apps/:id/webhook` | Disable webhook |
| `POST` | `/api/hooks/:id/:token` | Trigger via webhook |

### New UI

- **Share popover:** Publish toggle, slug, email restrictions, copy link
- **Webhook tab:** Enable/disable, trigger URL, token prefix, schema viewer
- **Settings page:** API keys, secrets (now with UI, not just API), password, system info
- **Setup flow:** First-time setup (only when auth is enabled)
- **Public run page** (`/p/:slug`): Standalone page for shared apps

### Definition of done (v2)

- [ ] Public URL accessible without auth, renders form and runs app
- [ ] Webhook triggers app action and returns result
- [ ] API key protects endpoints when `AUTH_ENABLED=true`
- [ ] Secrets manageable from UI (not just API)

---

## v3 -- Polished

**Goal:** Organization, production self-hosting, import/export.

### Features

- **Folders:** Group apps into folders on dashboard. Collapsible sections. Drag to reorder.
- **Custom domains:** Map a domain to a published app
- **Templates gallery:** Built-in starter apps, deploy with one click
- **Import from cloud Floom:** Export cloud app, import into floom-docker
- **Backup/restore:** Export SQLite + files as single archive
- **SMTP notifications:** Email on run failure or schedule completion
- **Resource monitoring:** Container stats, disk usage, run queue

### Definition of done (v3)

- [ ] Folders group apps on dashboard
- [ ] Point `app.example.com` to a published app
- [ ] Deploy from template gallery in UI
- [ ] Import a cloud Floom app with one command

---

## Out of scope (not planned)

- Multi-user / RBAC (single-tenant)
- Postgres (SQLite is sufficient)
- Kubernetes / Swarm orchestration
- Non-Python runtimes
- AI features (code generation, manifest generation)
- Billing / usage limits
