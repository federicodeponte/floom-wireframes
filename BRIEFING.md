# Floom Docker -- Self-Hosted Deployment Platform

## TL;DR

A single Docker container that turns Python scripts into web UIs, REST APIs, and MCP endpoints. No Convex, no Clerk, no E2B, no Vercel. Just `docker run floom`.

```bash
docker run -d -p 3000:3000 -v /var/run/docker.sock:/var/run/docker.sock -v floom-data:/data floomhq/floom-docker
```

Open `http://localhost:3000`. Deploy a Python script. Get a shareable URL with auto-generated UI.

---

## Table of Contents

1. [What Problem This Solves](#what-problem-this-solves)
2. [Competitive Landscape](#competitive-landscape)
3. [User Stories](#user-stories)
4. [Python App Format](#python-app-format)
5. [Manifest Spec](#manifest-spec)
6. [Execution Model](#execution-model)
7. [API Spec](#api-spec)
8. [UI Pages](#ui-pages)
9. [MCP Server](#mcp-server)
10. [Migration from floomhq/floom](#migration-from-floomhqfloom)
11. [What Gets Removed (and Why)](#what-gets-removed-and-why)
12. [Tech Stack Recommendation](#tech-stack-recommendation)
13. [Dockerfile](#dockerfile)
14. [Open Questions](#open-questions)
15. [Getting Started (for the developer building this)](#getting-started-for-the-developer-building-this)

---

## What Problem This Solves

AI agents generate Python scripts constantly. Developers write one-off automations daily. The gap between "working on my laptop" and "anyone can use it" is enormous: you need a web framework, a UI, hosting, auth, secret management, scheduling. Most scripts die in a terminal because the overhead of making them usable is too high.

Floom Docker closes that gap. Write a Python function, deploy it, get a web UI + API + MCP endpoint. Self-hosted, zero external dependencies, runs on any machine with Docker.

**The pitch in one line**: "docker run floom" and your Python scripts are production tools.

---

## Competitive Landscape

### Coolify (github.com/coollabsio/coolify)

Self-hosted Vercel/Netlify alternative. Deploys full web apps (Next.js, Laravel, Docker Compose stacks) with Git push. Has databases, SSL, domains.

- **Overlap**: self-hosted deployment platform
- **Difference**: Coolify deploys web apps. Floom deploys Python functions and auto-generates the UI. Coolify requires you to build a frontend. Floom turns `def run(x: str) -> dict` into a usable web form.
- **When to use Coolify instead**: you have a full web application (frontend + backend) and need a self-hosted PaaS.

### Dokku (github.com/dokku/dokku)

Mini Heroku. Git push to deploy, Heroku buildpacks, Procfiles. Single-server PaaS.

- **Overlap**: self-hosted, single-server, simple deployment
- **Difference**: Dokku deploys traditional web apps (processes with Procfiles). No auto-UI generation, no manifest-driven input/output, no MCP. You still need to build your own web interface.
- **When to use Dokku instead**: you want a general-purpose PaaS for any language/framework with Heroku-style workflow.

### CapRover (github.com/caprover/caprover)

Docker-based PaaS with a web dashboard. Supports one-click apps, custom Dockerfiles, automatic SSL.

- **Overlap**: self-hosted, Docker-based, web dashboard
- **Difference**: CapRover is infrastructure management (deploy containers, manage domains, SSL). Floom is function-level: you deploy a Python function and the platform generates everything else. CapRover doesn't know what your code does.
- **When to use CapRover instead**: you need multi-app Docker orchestration with load balancing and custom domains.

### n8n (github.com/n8n-io/n8n)

Visual workflow automation. Drag-and-drop nodes, 400+ integrations, self-hosted.

- **Overlap**: self-hosted automation platform, runs on Docker
- **Difference**: n8n is a visual workflow builder (connect nodes in a GUI). Floom is code-first (write Python, get UI). n8n targets non-developers building integrations. Floom targets developers who already have working Python code and want to make it accessible.
- **When to use n8n instead**: you need visual workflows with pre-built integrations (Slack, Google Sheets, etc.) and no coding.

### Windmill (github.com/windmill-labs/windmill)

Open-source developer platform. Scripts (Python, TypeScript, Go, Bash) become UIs, APIs, and scheduled jobs. Supports flows (multi-step workflows).

- **Overlap**: the closest competitor. Scripts become UIs, supports scheduling, self-hosted, Python-native.
- **Difference**: Windmill is a full platform (flows, approvals, error handling, multi-language, RBAC, audit logs). Floom is deliberately simpler: one function, one manifest, one container. Windmill requires PostgreSQL, has a complex setup, and targets teams with compliance needs. Floom targets a developer who wants to `docker run` and be done.
- **When to use Windmill instead**: you need multi-step workflows, approval gates, audit trails, or support for languages beyond Python.

### How Floom Docker Is Different

| | Coolify | Dokku | CapRover | n8n | Windmill | **Floom Docker** |
|---|---------|-------|----------|-----|----------|-----------------|
| Auto-UI from function signature | No | No | No | No | Yes | **Yes** |
| Python-first | No | No | No | Partial | Yes | **Yes** |
| Single container, zero config | No | No | No | Nearly | No (needs PG) | **Yes** |
| MCP endpoint for AI agents | No | No | No | No | No | **Yes** |
| Deploy from AI agent (Claude, Cursor) | No | No | No | No | No | **Yes** |
| Target user | DevOps | DevOps | DevOps | Non-dev | Dev teams | **Solo dev / AI agent** |
| Setup complexity | Medium | Low | Medium | Low | Medium | **Minimal** |

**Floom Docker's unique position**: the simplest path from "I have a Python function" to "anyone can use it via a web UI", deployable from an AI agent via MCP, running on your own hardware with zero cloud dependencies.

---

## User Stories

### Developer deploying a script

> "As a developer, I want to deploy a Python script on my server and get a web UI without writing HTML."

I wrote a script that analyzes CSV files. My PM needs to use it but can't run Python. I deploy it to Floom, share the URL, and she fills in a form and gets results. I never wrote a single line of HTML.

### Agency self-hosting client tools

> "As an agency, I want to self-host client automations on our own infra so client data never leaves our servers."

We build Python automations for clients (data processing, report generation, email classification). Each client gets their own Floom instance on our infra. No third-party cloud, no data leaving the network, easy to audit.

### Team lead enabling non-technical users

> "As a team lead, I want my team to run Python tools via a web UI without touching the terminal."

Our data team writes scripts for internal reporting. Instead of teaching everyone pip, virtualenvs, and CLI args, I deploy the scripts to Floom. Anyone on the team opens a URL, fills in the inputs, clicks Run.

### AI agent deploying code

> "As an AI agent (Claude Desktop, Cursor, etc.), I want to deploy code via MCP and get a run URL back."

A user in Claude Desktop says "write a script that summarizes URLs and deploy it." The agent writes the Python function, calls Floom's MCP `deploy` tool, and returns the live URL. The user never touches a terminal.

---

## Python App Format

### The `run()` function

Every Floom app has a single entry point: a function named `run` in the main Python file.

```python
def run(param1: str, param2: int = 10) -> dict:
    """Your logic here."""
    result = do_something(param1, param2)
    return {"result": result}
```

### Rules

1. **Function must be named `run`**. This is the entry point Floom calls.
2. **Parameters become form inputs**. Type hints determine the UI input types:
   - `str` -> text input
   - `int` / `float` -> number input
   - `bool` -> toggle/checkbox
   - Parameters with defaults are optional in the UI
3. **Return a dict**. Keys become output fields. Values can be strings, numbers, lists of dicts (tables), HTML strings, or base64-encoded files.
4. **Access secrets via `os.environ`**. API keys and credentials are injected as environment variables at runtime. Never hardcode secrets.
5. **Dependencies in manifest or requirements.txt**. Listed in `python_dependencies` (manifest field) or a `requirements.txt` file. Installed automatically on deploy.
6. **No framework needed**. No Flask, no FastAPI, no decorators. Just a plain function.

### Examples

**Simple: text processing (no dependencies, no secrets)**

```python
import re

def run(text: str, max_words: int = 100) -> dict:
    words = text.split()[:max_words]
    word_count = len(words)
    return {
        "result": " ".join(words),
        "word_count": word_count
    }
```

**With API keys and dependencies**

```python
import os
from google import genai

def run(url: str) -> dict:
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
    response = client.models.generate_content(
        model="gemini-2.0-flash",
        contents=f"Summarize the company at {url} in 3 sentences."
    )
    return {"summary": response.text}
```

**Returning structured data (table output)**

```python
import csv
import io

def run(csv_text: str) -> dict:
    reader = csv.DictReader(io.StringIO(csv_text))
    rows = list(reader)
    total = sum(float(r.get("amount", 0)) for r in rows)
    return {
        "rows": rows,
        "total": total,
        "count": len(rows)
    }
```

### Multi-file apps

For complex apps, use multiple files:

```
my-app/
  main.py          # contains run()
  helpers.py       # imported by main.py
  templates/
    report.html
  requirements.txt
```

`main.py` is the entry point. Other files are imported normally (`from helpers import parse_data`). The `requirements.txt` or manifest `python_dependencies` field handles pip packages.

Upload as a ZIP via API, or point the deploy command at a directory.

---

## Manifest Spec

The manifest is a JSON file that describes the app's interface. It determines the auto-generated UI, API validation, and scheduling behavior.

```json
{
  "name": "email-sorter",
  "description": "Sort and label Gmail inbox",
  "inputs": [
    {
      "name": "gmail_address",
      "label": "Gmail Address",
      "type": "text",
      "description": "The Gmail account to sort",
      "required": true
    },
    {
      "name": "style",
      "label": "Sorting Style",
      "type": "enum",
      "options": ["labels", "folders"],
      "default": "labels",
      "required": false
    },
    {
      "name": "max_emails",
      "label": "Max Emails to Process",
      "type": "number",
      "min": 1,
      "max": 1000,
      "default": 100,
      "required": false
    }
  ],
  "outputs": [
    {"name": "result", "label": "Result", "type": "json"},
    {"name": "report", "label": "Report", "type": "pdf"}
  ],
  "python_dependencies": ["google-auth", "google-api-python-client"],
  "secrets_needed": ["GMAIL_APP_PASSWORD"],
  "schedule": "0 7 * * *",
  "scheduleInputs": {
    "gmail_address": "team@company.com",
    "style": "labels"
  },
  "manifest_version": "1.0"
}
```

### Field reference

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Display name. Also used as the URL slug (kebab-cased). |
| `description` | string | Yes | One-line description shown in dashboard and API. |
| `inputs` | array | Yes | Input fields. Each becomes a form element in the UI. |
| `outputs` | array | Yes | Output fields. Determines how results are displayed. |
| `python_dependencies` | string[] | No | Pip packages to install. Pinned versions recommended (`"httpx==0.27.0"`). |
| `secrets_needed` | string[] | No | Environment variable names required at runtime. User must set these in settings before running. |
| `schedule` | string | No | Cron expression for automated runs. Standard 5-field cron (`minute hour day month weekday`). |
| `scheduleInputs` | object | No | Default input values for scheduled runs. Keys must match input names. |
| `manifest_version` | string | Yes | Schema version. Currently `"1.0"`. |

### Input types

| Type | Python receives | UI element | Notes |
|------|----------------|------------|-------|
| `text` | `str` | Text input | Short strings: names, IDs, queries |
| `textarea` | `str` | Multi-line textarea | Long text (500+ chars) |
| `url` | `str` | URL input (validated) | Links, API endpoints |
| `number` | `int` or `float` | Number input | Supports `min`, `max`, `default` |
| `enum` | `str` | Dropdown select | Requires `options` array |
| `boolean` | `bool` | Toggle switch | `default` is `false` if omitted |
| `date` | `str` | Date picker | ISO 8601 string (`"2026-01-15"`) |
| `file` | `str` | File upload | Receives a local file path. Download/read from that path in your function. |

### Output types

| Type | Python returns | UI display |
|------|---------------|------------|
| `text` | `str` | Rendered text block |
| `json` | `dict` or `list` | Formatted JSON viewer |
| `table` | `list[dict]` | HTML table. Optionally specify `columns` array for ordering. |
| `number` | `int` or `float` | Formatted number |
| `html` | `str` (HTML) | Rendered HTML (sanitized) |
| `pdf` | `str` (base64) | PDF viewer/download link |
| `image` | `str` (base64) | Inline image display |

### Manifest compatibility with current Floom

The manifest format is identical to `floomhq/floom`. Existing manifests work without modification. The only behavioral difference is the `file` input type: current Floom passes an R2 URL (cloud storage), while floom-docker passes a local file path.

---

## Execution Model

How user code actually runs when someone clicks "Run" or calls the API.

### Three options considered

#### Option A: Docker-in-Docker

Each app runs in its own Docker container, spawned on demand.

- **Pros**: full isolation, each app has its own filesystem, network, process space
- **Cons**: heavier (container startup overhead per run), requires Docker socket access, more complex error handling

#### Option B: venv isolation

Each app gets a Python virtualenv. Code runs as a subprocess.

- **Pros**: lightweight, fast startup, simple implementation
- **Cons**: weak isolation (shared kernel, shared filesystem unless chrooted), one bad app can affect others, dependency conflicts between apps possible if venvs leak

#### Option C: Pre-built Docker images per app (RECOMMENDED)

`docker build` on deploy (creates a cached image with deps installed), `docker run` on execute.

- **Pros**: full isolation (like Option A), but deps are pre-installed so runs start fast (no pip install on every run). Image caching means rebuilds only happen on code/dep changes. Clean separation between "deploy" and "run" phases.
- **Cons**: requires Docker socket access, disk usage grows with number of apps (one image per app), initial deploy is slower (building the image)

**Recommendation: Option C.** This is what the runit-app repo already implements. The deploy phase builds a Docker image (based on a Python 3.11 base image with common packages pre-installed). The run phase does `docker run` with the pre-built image, injecting secrets as env vars and mounting input files. The image is cached, so subsequent runs are fast.

> **OPEN QUESTION**: For v1, Option B (venv isolation) is simpler to implement and sufficient for a single-user self-hosted instance. Ship with venv, migrate to Option C when isolation becomes a hard requirement. Or ship with Option C from the start since runit-app already has the Docker execution code.

### Execution flow

```
Deploy:
  1. User uploads code.zip + manifest.json (via API or UI)
  2. Server validates manifest, extracts files
  3. Server builds Docker image:
     FROM python:3.11-slim
     COPY code/ /app/
     RUN pip install -r /app/requirements.txt
     (or pip install from manifest python_dependencies)
  4. Image tagged as floom-app-{app-id}:{version}
  5. App record created in SQLite

Run:
  1. User submits inputs (via UI form, API call, or MCP tool)
  2. Server creates a run record (status: pending)
  3. Server spawns container:
     docker run --rm \
       --memory=512m --cpus=1 \
       --network=none \
       -e SECRET_NAME=value \
       -v /tmp/input-files:/input \
       floom-app-{app-id}:{version} \
       python /app/entrypoint.py '{"param1": "value"}'
  4. entrypoint.py calls run() with deserialized inputs
  5. stdout captured as JSON output
  6. Run record updated (status: success/error, outputs, duration)
```

### Resource limits

Configurable via environment variables on the Floom container:

| Variable | Default | Description |
|----------|---------|-------------|
| `RUNNER_MEMORY` | `512m` | Max memory per app run |
| `RUNNER_CPUS` | `1` | Max CPUs per app run |
| `RUNNER_TIMEOUT` | `300` | Max execution time in seconds |
| `RUNNER_NETWORK` | `none` | Network mode (`none` = no internet, `bridge` = internet access) |

Apps that exceed memory or timeout are killed. The run record gets status `error` with errorType `timeout` or `oom`.

### Concurrency

v1: runs are sequential (one at a time). A queue ensures requests are processed in order.

Future: configurable concurrency limit (`MAX_CONCURRENT_RUNS=3`).

---

## API Spec

All endpoints served at `http://localhost:3000/api/`. Auth via `Authorization: Bearer <api-key>` header. The API key is generated on first setup (shown once, stored hashed).

### Apps

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy a new app (upload code + manifest) |
| `GET` | `/api/apps` | List all apps |
| `GET` | `/api/apps/:id` | Get app details (manifest, versions, status) |
| `POST` | `/api/apps/:id/run` | Execute app with given inputs |
| `GET` | `/api/apps/:id/runs` | List run history (paginated) |
| `GET` | `/api/apps/:id/runs/:runId` | Get specific run result |
| `POST` | `/api/apps/:id/update` | Deploy new version (upload new code + manifest) |
| `POST` | `/api/apps/:id/rollback` | Revert to previous version |
| `DELETE` | `/api/apps/:id` | Remove app (deletes image, records, files) |

### Secrets

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/secrets` | Store a secret (`{"name": "API_KEY", "value": "sk-..."}`) |
| `GET` | `/api/secrets` | List secret names (values never returned) |
| `DELETE` | `/api/secrets/:name` | Delete a secret |

### System

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Health check (returns `{"ok": true}`) |
| `POST` | `/api/setup` | First-time setup (set password, get API key) |
| `POST` | `/api/auth/login` | Login (returns JWT for UI session) |

### Example: deploy and run

```bash
# Deploy
curl -X POST http://localhost:3000/api/apps \
  -H "Authorization: Bearer floom_abc123" \
  -H "Content-Type: multipart/form-data" \
  -F "code=@my-script.zip" \
  -F 'manifest={"name":"URL Summarizer","description":"Summarize any URL","inputs":[{"name":"url","type":"url","required":true}],"outputs":[{"name":"summary","type":"text"}],"python_dependencies":["google-genai"],"secrets_needed":["GEMINI_API_KEY"],"manifest_version":"1.0"}'

# Response: {"id": "app_xyz", "name": "URL Summarizer", "status": "deploying"}

# Run (after deploy completes)
curl -X POST http://localhost:3000/api/apps/app_xyz/run \
  -H "Authorization: Bearer floom_abc123" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com"}'

# Response: {"runId": "run_abc", "status": "pending"}

# Poll for result
curl http://localhost:3000/api/apps/app_xyz/runs/run_abc \
  -H "Authorization: Bearer floom_abc123"

# Response: {"runId": "run_abc", "status": "success", "outputs": {"summary": "..."}, "durationMs": 2340}
```

### Error responses

All errors follow the format:

```json
{
  "error": "human_readable_message",
  "code": "ERROR_CODE"
}
```

| HTTP Status | Code | Meaning |
|-------------|------|---------|
| 400 | `INVALID_MANIFEST` | Manifest validation failed |
| 400 | `MISSING_SECRET` | App requires secrets that are not configured |
| 401 | `UNAUTHORIZED` | Missing or invalid API key |
| 404 | `NOT_FOUND` | App or run not found |
| 409 | `ALREADY_RUNNING` | App already has a run in progress |
| 500 | `EXECUTION_ERROR` | App code threw an exception |
| 504 | `TIMEOUT` | App exceeded execution timeout |

---

## UI Pages

The web interface is the primary way non-technical users interact with deployed apps. The visual design is based on the V4 wireframes adapted for single-tenant self-hosted use.

**Design source:** [`docs/wireframes-v4-gallery.html`](docs/wireframes-v4-gallery.html) -- open locally to see all screen patterns.

### `/` -- Dashboard

Adapted from the V4 gallery "My Apps" tab. A card grid (3-column) of all deployed apps.

**Each app card:**
- Icon letter in brackets (e.g., `[E]`), app name, version badge (`v1`, `v2`, ...), short description
- Status dot: green (#22c55e) for active, grey (#d1d5db) for draft/inactive
- Run count (e.g., "47 runs")
- Category chips (e.g., AI, Data, Reporting, Scraping, Email)
- "Open →" CTA button

**Draft apps:** dashed border, yellow "Draft" badge, grey status dot, "Continue editing →" CTA instead of "Open →".

**Top area:**
- Category filter chips across the top: All, AI, Data, Reporting, Scraping, Email. Active chip uses chip-active style (#333 bg, white text).
- Search bar, right-aligned
- "+ Deploy App" button in top-right of the card grid area

**Empty state:** "You haven't deployed any apps yet." with deploy instructions and a link to docs.

### `/apps/:id` -- App Detail

Adapted from V4 Screen 5 (`/p/[slug]`).

**Header:**
- Back link: "← Back to dashboard"
- Icon letter, app name, version badge, category chips
- Description and run count

**Tabs: Run | History | Versions | Settings**

**Run tab (default):**
- Auto-generated input form from the app manifest. Each input type renders the appropriate form element (text field, number input, dropdown, file upload, toggle).
- "Run" button. Shows loading state during execution.
- Output display area below the form. Renders based on output types (text block, JSON viewer, table, HTML preview, image).
- Error display with log panel if the run failed.

**History tab:**
- Table of past runs: timestamp, status badge, duration, trigger type (manual / scheduled / API), truncated output preview.
- Click a row to expand full inputs, outputs, and logs.

**Versions tab:**
- List of deployed versions: version number, change note, timestamp.
- "Rollback" button on each version (except current).
- Current version highlighted.

**Settings tab:**
- Edit name and description
- Schedule configuration: cron expression input, enable/disable toggle, schedule inputs
- Public sharing toggle: when enabled, generates a public URL at `/apps/:id/public` that anyone can access without auth
- Danger zone: delete app (with confirmation dialog)

### `/settings` -- Settings

- **API Key**: show masked key (prefix only), "Regenerate" button (shows full key once after regeneration, then only the prefix)
- **Secrets**: list of secret names (values never displayed), add/delete buttons
- **Password**: change password form (current + new + confirm)
- **System info**: Floom version, uptime, disk usage

### `/setup` -- First-Time Setup

Shown only on first launch when no admin account exists.

- Set admin password
- Generate API key (displayed once, never shown again)
- Welcome message + "Deploy your first app" CTA

### Design System

Visual patterns derived from V4 wireframes, adapted for the single-tenant self-hosted context.

**Nav bar:** `[F]` Floom logo on the left, page links in the center, right side varies by page (search, deploy button, etc.).

**Cards:** 2px solid #bbb border, 8px border-radius, 16px padding, white background.

**Draft cards:** 2px dashed #ccc border, #fafafa background.

**Chips:** 1px solid #ccc, pill shape (large border-radius), 12px font size. Active state: #333 background, white text.

**Status dot:** 8px circle. Active: #22c55e. Inactive/draft: #d1d5db.

**Buttons:** Two variants:
- `btn-outline`: 2px solid #333 border, 6px border-radius, transparent background
- `btn-filled`: #333 background, white text, 6px border-radius

**Version badges:** `text-xs`, `text-gray-400` (small, muted text).

---

## MCP Server

Floom Docker exposes a built-in MCP (Model Context Protocol) endpoint, making every instance discoverable and usable by AI agents.

### Endpoint

`http://localhost:3000/mcp` (HTTP+SSE transport, following the MCP spec)

### Tools exposed

| Tool | Description | Parameters |
|------|-------------|------------|
| `deploy` | Upload and deploy a new app | `code` (string, Python source), `manifest` (object) |
| `run` | Execute an app | `appId` (string), `inputs` (object) |
| `list` | List all deployed apps | none |
| `get` | Get app details and latest run | `appId` (string) |
| `update` | Deploy a new version | `appId` (string), `code` (string), `manifest` (object) |

### Usage from Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "floom": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer floom_abc123"
      }
    }
  }
}
```

Then in conversation: "Deploy this Python script on Floom" and the agent calls the `deploy` tool.

### Usage from Claude Code

Add to `.claude/settings.json` or configure as an MCP server. The `/floom` skill (from the main `floomhq/floom` repo) can be adapted to call the self-hosted MCP endpoint instead of the cloud API.

### Usage from Cursor / Windsurf / other MCP clients

Any MCP-compatible client can connect to the endpoint. The tools follow standard MCP tool schema with JSON Schema parameter definitions.

### Why MCP matters

MCP is the differentiator. No other self-hosted platform exposes an MCP endpoint. This means:
- AI agents can deploy code without human intervention
- The "deploy and run" loop is fully automatable
- Floom instances become first-class tools in any agent's toolkit

---

## Migration from floomhq/floom

For users moving from the cloud Floom (floomhq/floom) to self-hosted.

### What carries over

- **App code**: the `run()` function pattern is identical. Copy your `code.py` as-is.
- **Manifests**: the manifest format is the same. Copy your `manifest.json` as-is.
- **Templates**: all built-in templates (text-summarizer, email-template-generator, web-scraper, etc.) work without modification.

### What changes

| Aspect | Cloud Floom | floom-docker |
|--------|------------|--------------|
| File inputs | R2 URL (download with `requests.get()`) | Local file path (read with `open()`) |
| Published URL | `dashboard.floom.dev/a/:slug` | `localhost:3000/apps/:id/public` |
| Secrets storage | Convex (AES-256, cloud) | SQLite (AES-256, local) |
| Auth | Clerk (SSO, Google, email) | Simple password + API key |
| Execution | E2B sandbox (cloud) | Docker container (local) |

### Migration steps

1. Export app code and manifest from cloud Floom (via API or dashboard download)
2. Deploy to floom-docker (`POST /api/apps` with the same code + manifest)
3. Re-add secrets in floom-docker settings (secrets are not exported for security)
4. If your app uses `file` inputs: update code to read from a local path instead of downloading from a URL (or keep `requests.get()`, it still works if the path is a URL)
5. Update any external references to the published URL

### What does NOT need migration

- No Clerk users to migrate (floom-docker uses its own auth)
- No billing/payment data (floom-docker has no billing)
- No workspace/org structure to recreate (floom-docker is single-tenant)

---

## What Gets Removed (and Why)

| Component | Cloud Floom | floom-docker | Why the change |
|-----------|------------|--------------|----------------|
| **Backend** | Convex (real-time sync, cloud functions) | SQLite + Hono/Express | Self-contained. No external service, no vendor lock-in. SQLite is a single file, easy to back up. |
| **Auth** | Clerk (SSO, Google OAuth, magic links) | Password + API key (jose JWT) | No external service dependency. For a single-user self-hosted tool, Clerk is overkill. |
| **Execution** | E2B sandboxes (cloud, SOC 2) | Docker containers (local) | Full control over dependencies. No per-run cloud costs. No external API calls during execution. |
| **Storage** | Cloudflare R2 (S3-compatible cloud) | Local filesystem (`/data/uploads/`) | No cloud dependency. Files live on the same machine. Back up by copying the volume. |
| **Hosting** | Vercel (serverless, edge) | Self-hosted Docker container | The entire point of this repo. |
| **Email** | Resend (transactional email API) | Optional SMTP config (or none) | Most self-hosted users don't need email notifications. If they do, any SMTP server works. |
| **Analytics** | PostHog (product analytics) | None | Privacy-first. Self-hosted tool on your own server, no telemetry. Add your own if needed. |
| **AI features** | Gemini (workspace branding, AI generation) | None (v1) | Keep it simple. AI features are Product B territory (Vlad's builder). |

---

## Tech Stack Recommendation

```
Runtime:        Node.js 20+ (LTS)
Framework:      Hono (lightweight, fast, familiar API for Express devs)
Database:       better-sqlite3 (embedded, zero config, single file)
Execution:      dockerode (Node.js Docker API client)
Scheduling:     node-cron (in-process cron, triggers runs via internal API)
Auth:           jose (JWT creation/verification) + bcrypt (password hashing)
File handling:  multer (multipart uploads) + local filesystem
MCP:            @modelcontextprotocol/sdk (official MCP SDK)
Frontend:       React (embedded in Hono via static serving, or htmx for simplicity)
```

### Why Hono over Next.js

Next.js adds SSR complexity, a build step, React Server Components, and a heavier Docker image. Floom Docker is primarily an API server with a UI bolted on. Hono serves the API natively and can serve a static React SPA (or even htmx pages) for the UI. Simpler, faster, smaller image.

> **OPEN QUESTION**: If we want to reuse React components from the existing Floom dashboard, Next.js makes that easier. But the dashboard depends heavily on Convex hooks, so the components would need rewriting either way. Hono + a lightweight React SPA (built with Vite) is the recommended path.

### Why SQLite over Postgres

Single file, zero config, zero dependencies, embedded in the process. For a single-user self-hosted tool processing dozens (not millions) of runs per day, SQLite is more than sufficient. The entire database lives in the mounted volume. Backup = copy one file.

### Database schema (SQLite)

```sql
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  manifest TEXT NOT NULL,       -- JSON string
  status TEXT DEFAULT 'active', -- active | deploying | failed
  current_version INTEGER DEFAULT 1,
  schedule TEXT,                -- cron expression or null
  schedule_enabled INTEGER DEFAULT 0,
  schedule_inputs TEXT,         -- JSON string
  public_access INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE app_versions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  version INTEGER NOT NULL,
  code_path TEXT NOT NULL,      -- path to code directory in /data/uploads/
  docker_image TEXT,            -- docker image tag
  change_note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  version_id TEXT NOT NULL REFERENCES app_versions(id),
  inputs TEXT,                  -- JSON string
  outputs TEXT,                 -- JSON string
  logs TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', -- pending | running | success | error | timeout
  error TEXT,
  error_type TEXT,              -- timeout | syntax_error | runtime_error | missing_secret
  triggered_by TEXT DEFAULT 'manual', -- manual | schedule | api | mcp
  duration_ms INTEGER,
  started_at TEXT DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE TABLE secrets (
  name TEXT PRIMARY KEY,
  encrypted_value TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- config stores: api_key_hash, password_hash, setup_complete
```

---

## Dockerfile

```dockerfile
FROM node:20-alpine

# Docker CLI for spawning app containers
RUN apk add --no-cache docker-cli

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --production

COPY . .

# Create data directory
RUN mkdir -p /data/uploads /data/apps

EXPOSE 3000

VOLUME /data

ENV NODE_ENV=production
ENV DATABASE_PATH=/data/floom.db
ENV UPLOADS_PATH=/data/uploads
ENV PORT=3000

CMD ["node", "server.js"]
```

### Docker Compose (recommended for users)

```yaml
version: "3.8"

services:
  floom:
    image: floomhq/floom-docker
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - RUNNER_MEMORY=${RUNNER_MEMORY:-512m}
      - RUNNER_CPUS=${RUNNER_CPUS:-1}
      - RUNNER_TIMEOUT=${RUNNER_TIMEOUT:-300}
      - RUNNER_NETWORK=${RUNNER_NETWORK:-none}
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - floom-data:/data

volumes:
  floom-data:
    driver: local
```

### Running

```bash
# One-liner
docker run -d -p 3000:3000 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v floom-data:/data \
  floomhq/floom-docker

# Open browser, complete first-time setup
open http://localhost:3000
```

First-time setup: set a password, get your API key. Done.

---

## Open Questions

Things that are deliberately unresolved. Decisions should be made during or after v1 implementation, not before.

**Framework choice**
Hono is recommended (lightweight, fast). But if significant React component reuse from the existing Floom dashboard is feasible, Next.js could save frontend time. Decision: start with Hono + Vite React SPA. Switch only if the frontend becomes the bottleneck.

**Docker-in-Docker security**
Running Docker inside Docker (mounting the host Docker socket) has security implications: the container can access all Docker resources on the host. Alternatives: Podman (rootless, daemonless), Sysbox (nested containers), or venv-only for v1. The runit-app repo already uses Docker socket mounting successfully. Recommendation: ship with Docker socket for v1, document the security implications, explore Podman for v2.

**Single-tenant vs multi-tenant**
v1 is single-tenant: one Floom instance = one user/team. Multi-tenant (multiple users with RBAC) adds significant complexity (user management, permissions, data isolation). Add multi-tenant only if there is a concrete need (e.g., a cloud-hosted version, or a team requests it).

**Database scaling**
SQLite handles the expected load easily (hundreds of apps, thousands of runs per day). If usage grows beyond that (unlikely for self-hosted), migrate to Postgres. better-sqlite3 is synchronous, which simplifies the codebase. Switch only when SQLite becomes the bottleneck, not before.

**Package name**
Options: `floom-docker`, `floom-self-hosted`, `floom-oss`, just `floom`. Recommendation: `floom-docker` for the repo name (clear what it is), `floomhq/floom-docker` for the Docker image (matches the GitHub org/repo pattern).

**License**
- MIT: maximum adoption, no restrictions, companies can use without legal review
- Apache 2.0: like MIT but with patent protection
- AGPL: forces cloud providers to open-source modifications (n8n uses this). Protects against AWS/GCP offering "managed Floom" without contributing back.

Recommendation: MIT for v1 (maximize adoption). Consider AGPL later if cloud providers become a concern.

**Frontend approach**
Options: (a) Hono + htmx (server-rendered, minimal JS, fast to build), (b) Hono + Vite React SPA (richer interactions, reuse React knowledge), (c) Next.js (full SSR, heaviest). Recommendation: Vite React SPA served by Hono. Best balance of interactivity and simplicity.

**Marketplace model**
If a cloud-hosted version launches (floom.dev), how does the marketplace work? Who hosts the apps? Self-hosted instances could publish to a central registry, or the marketplace is cloud-only. Defer entirely, this is a post-traction decision.

**Compatibility with Product B (Vlad's AI builder)**
Should floom-docker be able to receive apps created by Vlad's AI builder? If both products share the same manifest + run() function format, interop is automatic. Keep the format stable and this works for free. No special integration needed for v1.

---

## Getting Started (for the developer building this)

### Build order

1. **Scaffold the project**: `mkdir floom-docker && cd floom-docker && npm init -y && npm install hono @hono/node-server better-sqlite3 dockerode multer jose bcryptjs node-cron`
2. **Database**: set up SQLite schema, write the store layer (apps, runs, secrets, config)
3. **Auth**: first-time setup flow (set password, generate API key), JWT middleware, API key middleware
4. **Deploy API**: `POST /api/apps` -- accept code + manifest, validate, store files, build Docker image
5. **Run API**: `POST /api/apps/:id/run` -- spawn Docker container, capture output, update run record
6. **List/Get APIs**: `GET /api/apps`, `GET /api/apps/:id`, `GET /api/apps/:id/runs`
7. **Frontend**: React SPA with dashboard, app detail page (auto-generated form from manifest), run history
8. **Scheduling**: node-cron jobs from stored cron expressions, trigger runs with scheduleInputs
9. **Secrets**: encrypted storage, injected as env vars into Docker containers at run time
10. **MCP endpoint**: `@modelcontextprotocol/sdk` server at `/mcp`, exposing deploy/run/list/get/update tools
11. **Versioning and rollback**: version tracking per app, rollback endpoint
12. **Public sharing**: toggle on app settings, public run page without auth
13. **Package as Dockerfile**: multi-stage build, minimize image size, publish to Docker Hub

### Reference implementations

- **runit-app** (`federicodeponte/runit-app`): has Docker execution (dockerode + Docker socket), encrypted secrets, run history, API key auth. The `services/control-plane/` and `services/runner/` directories are directly relevant.
- **floomhq/floom**: has the manifest format, template structure, auto-UI generation, MCP skill. The `convex/schema.ts` shows the data model, `templates/` shows example apps, `BUILDING.md` has the full manifest spec.

### Key files to study

| File | What to learn from it |
|------|----------------------|
| `floomhq/floom/BUILDING.md` | Manifest format, input/output types, API shape |
| `floomhq/floom/templates/*/` | Example apps with manifests |
| `floomhq/floom/convex/schema.ts` | Data model (apps, versions, runs, secrets) |
| `runit-app/services/runner/Dockerfile` | Runner Docker image (Python base, pre-installed deps) |
| `runit-app/docker-compose.yml` | Docker socket mounting, volume setup, env var config |
| `runit-app/services/control-plane/` | Hono.js API server pattern, route structure, auth middleware |
| `runit-app/packages/mcp-server/` | MCP server implementation |

### Definition of done (v1)

- [ ] `docker run -p 3000:3000 -v /var/run/docker.sock:/var/run/docker.sock -v floom-data:/data floomhq/floom-docker` starts and serves the UI
- [ ] First-time setup: set password, get API key
- [ ] Deploy a Python app via API (upload code + manifest)
- [ ] Auto-generated UI from manifest inputs renders correctly
- [ ] Run an app via UI and API, see outputs
- [ ] Secrets management (add, list, delete, injected at runtime)
- [ ] Cron scheduling works
- [ ] App versioning and rollback
- [ ] MCP endpoint responds to deploy/run/list/get/update
- [ ] Public sharing toggle generates a working public URL
- [ ] All existing Floom templates (text-summarizer, email-template-generator, etc.) deploy and run successfully

---

## Relationship to Other Repos

| Repo | What it is | Relationship |
|------|-----------|--------------|
| `floomhq/floom` | Cloud product: Convex + Clerk + E2B + Vercel | Shares the concept (Python function to UI/API) and manifest format. No shared code. |
| `floomhq/floom-docker` | Self-hosted product (this repo) | Standalone. Zero cloud dependencies. |
| `federicodeponte/runit-app` | Earlier self-hosted prototype (Supabase + Modal/Docker) | Reference implementation. Docker execution code, Hono.js patterns, and MCP server are directly reusable. |

The three repos share the same idea but are separate codebases. floom-docker is the clean-slate self-hosted version, learning from both predecessors.
