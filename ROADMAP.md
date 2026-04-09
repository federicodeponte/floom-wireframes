# Floom Docker -- Roadmap

## Principles

1. **API-first.** Every feature is an API endpoint. The UI is a thin client that calls the API. No UI-only features, ever.
2. **No auth in v0.** Single-user, runs on your machine. No passwords, no API keys. Auth comes when there's a reason (remote access, multi-user).
3. **Secrets from day one.** Most useful apps need API keys. A deploy system without secrets is a toy.
4. **Docker for execution.** Dependencies are installed at build time (Docker image), not at runtime. Any pip package just works.
5. **Manifest-driven UI.** The manifest defines inputs and outputs. The UI auto-generates from it. Same manifest format as cloud Floom.
6. **Ship fast, iterate.** Each version is usable on its own. No half-built features across versions.

---

## v0 -- Working Prototype

**Goal:** Deploy a Python app, run it, see the output. End-to-end in one sitting.

### What it does

- `docker run -p 3000:3000 -v /var/run/docker.sock:/var/run/docker.sock -v floom-data:/data floomhq/floom-docker`
- Open `localhost:3000`, see a dashboard (empty state)
- Deploy an app via API: `POST /api/apps` with code zip + manifest JSON
- App appears on dashboard as a card
- Click app, see auto-generated form from manifest inputs
- Fill form, click Run, see output rendered by type (text, table, JSON, HTML, image, PDF)
- Secrets: store secrets via API, injected as env vars at runtime
- Run history: every run is logged with status, duration, inputs, outputs

### API (v0)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy new app (multipart: code zip + manifest) |
| `GET` | `/api/apps` | List all apps |
| `GET` | `/api/apps/:id` | Get app details |
| `POST` | `/api/apps/:id/run` | Run app with inputs |
| `GET` | `/api/apps/:id/runs` | List run history |
| `GET` | `/api/apps/:id/runs/:runId` | Get run result |
| `DELETE` | `/api/apps/:id` | Delete app (removes image + records) |
| `POST` | `/api/secrets` | Store a secret |
| `GET` | `/api/secrets` | List secret names |
| `DELETE` | `/api/secrets/:name` | Delete a secret |
| `GET` | `/api/health` | Health check |

### UI pages (v0)

- **`/`** -- Dashboard: card grid of apps, empty state with instructions
- **`/apps/:id`** -- App detail: auto-generated run form, output panel, run history list

### Execution flow (v0)

1. User uploads `code.zip` + `manifest.json` via `POST /api/apps`
2. Server validates manifest, extracts files to `/data/apps/{id}/`
3. Server builds Docker image: `python:3.11-slim` base, copies code, `pip install` deps from manifest
4. Image tagged `floom-app-{id}:1`
5. App record created in SQLite (status: active)
6. User hits `POST /api/apps/{id}/run` with inputs
7. Server creates run record (status: pending)
8. Server spawns container: resource limits, secrets as env vars, inputs as JSON arg
9. Container runs `run()`, prints JSON output to stdout
10. Server captures output, updates run record (status: success/error, duration, outputs)

### What v0 does NOT have

- No auth (no password, no API key, no JWT)
- No versioning (deploy overwrites, no rollback)
- No scheduling
- No MCP
- No public sharing
- No webhooks
- No folders
- No templates gallery

### Tech stack (v0)

```
Server:     Hono (Node.js)
Database:   better-sqlite3
Docker:     dockerode
Frontend:   React + Vite (served by Hono as static files)
Container:  node:20-alpine + docker-cli
```

### Build order (v0)

1. `npm init`, install hono, better-sqlite3, dockerode, multer
2. SQLite schema: `apps`, `runs`, `secrets` tables
3. `POST /api/apps` -- receive zip + manifest, validate, extract, build Docker image
4. `GET /api/apps` + `GET /api/apps/:id` -- list and detail
5. `POST /api/secrets` + `GET /api/secrets` + `DELETE /api/secrets/:name`
6. `POST /api/apps/:id/run` -- spawn container, capture output, store run
7. `GET /api/apps/:id/runs` + `GET /api/apps/:id/runs/:runId`
8. `DELETE /api/apps/:id` -- remove image + files + records
9. `GET /api/health`
10. React SPA: dashboard (card grid), app detail (form + output + history)
11. Dockerfile + docker-compose.yml
12. Test with a real app (e.g. URL summarizer with GEMINI_API_KEY secret)

### Definition of done (v0)

- [ ] `docker compose up` starts the server
- [ ] Deploy an app via curl, it appears on dashboard
- [ ] Run the app via UI, output displays correctly
- [ ] Secrets injected at runtime (app can use `os.environ["KEY"]`)
- [ ] Run history shows past runs with status and duration
- [ ] Delete app removes everything (image, files, records)

---

## v1 -- Usable Product

**Goal:** Versioning, scheduling, update flow. You can rely on this for real work.

### New features

- **App versioning:** Each deploy creates a new version. Version history visible. Rollback to any previous version.
- **Update flow:** `POST /api/apps/:id/update` deploys new code as next version. Old image kept for rollback.
- **Cron scheduling:** Set a cron expression + default inputs. Runs automatically. Enable/disable toggle.
- **Labels/tags:** Attach labels to apps for filtering on dashboard.
- **Search + filter:** Search apps by name/description, filter by label on dashboard.

### New API endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps/:id/update` | Deploy new version |
| `POST` | `/api/apps/:id/rollback` | Rollback to previous version |
| `GET` | `/api/apps/:id/versions` | List version history |

### New UI

- **Versions tab** on app detail: version list with rollback buttons
- **Schedule config** in app settings: cron input, toggle, default inputs
- **Label chips** on dashboard cards, filter bar

### Definition of done (v1)

- [ ] Deploy v2 of an app, both versions stored, v2 active
- [ ] Rollback to v1, app runs v1 code
- [ ] Cron schedule triggers runs automatically
- [ ] Labels filter apps on dashboard

---

## v2 -- Powerful

**Goal:** External integrations. Other tools and people can use your apps.

### New features

- **API key auth:** Generate API keys for programmatic access. Optional (off by default for local use, enable for remote/shared access).
- **MCP endpoint:** `GET /mcp` exposes apps as MCP tools. Claude, Cursor, Windsurf can deploy and run apps.
- **Public sharing:** Toggle an app as public. Generates a `/p/:slug` URL anyone can access without auth. Optional email restriction.
- **Webhooks:** Enable webhook per app. Token-based trigger URL. Sync (`?wait=N`) and async (poll) modes.
- **Folders:** Group apps into folders on dashboard. Collapsible sections. Apps can belong to one folder.

### New API endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/setup` | Set password + generate API key |
| `POST` | `/api/auth/login` | Login (returns JWT) |
| `POST` | `/api/keys` | Create API key |
| `DELETE` | `/api/keys/:id` | Revoke API key |
| `GET` | `/mcp` | MCP endpoint (SSE transport) |
| `POST` | `/api/apps/:id/publish` | Publish app (public URL) |
| `POST` | `/api/apps/:id/unpublish` | Unpublish app |
| `POST` | `/api/apps/:id/webhook` | Enable/regenerate webhook |
| `DELETE` | `/api/apps/:id/webhook` | Disable webhook |
| `POST` | `/api/hooks/:id/:token` | Trigger via webhook |
| `POST` | `/api/folders` | Create folder |
| `GET` | `/api/folders` | List folders |
| `PATCH` | `/api/folders/:id` | Rename folder |
| `DELETE` | `/api/folders/:id` | Delete folder (apps move to root) |
| `PATCH` | `/api/apps/:id` | Update app metadata (name, folder, labels) |

### New UI

- **MCP config page:** Show connection config for Claude Desktop / Claude Code / Cursor
- **Share popover:** Publish toggle, slug, email restrictions, copy link
- **Webhook tab:** Enable/disable, show trigger URL, show token prefix, schema viewer
- **Folders:** Sidebar or collapsible groups on dashboard, drag to reorder
- **Settings page:** API keys, password, system info
- **Setup flow:** First-time setup (only when auth is enabled)

### Definition of done (v2)

- [ ] MCP endpoint works from Claude Desktop (deploy + run an app)
- [ ] Public URL accessible without auth
- [ ] Webhook triggers app and returns result
- [ ] Folders group apps on dashboard
- [ ] API key protects endpoints when enabled

---

## v3 -- Polished

**Goal:** Production-grade self-hosting. Custom domains, notifications, import/export.

### Features (tentative)

- **Custom domains:** Map a domain to a published app (reverse proxy config)
- **SMTP notifications:** Email on run failure, schedule completion
- **Import from cloud Floom:** Export cloud app, import into floom-docker (code + manifest + secrets)
- **Templates gallery:** Built-in starter apps, deploy with one click
- **Backup/restore:** Export SQLite + files as single archive, restore from archive
- **Resource monitoring:** Dashboard widget showing container stats, disk usage, run queue

### Definition of done (v3)

- [ ] Point `app.example.com` to a published app
- [ ] Get email when scheduled run fails
- [ ] Import a cloud Floom app with one command
- [ ] Deploy from template gallery in UI

---

## Out of scope (not planned)

- Multi-user / RBAC (this is single-tenant)
- Postgres (SQLite is sufficient)
- Kubernetes / Swarm orchestration
- Non-Python runtimes
- AI features (code generation, manifest generation)
- Billing / usage limits
