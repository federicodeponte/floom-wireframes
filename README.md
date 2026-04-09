# Floom Docker

Self-hosted Floom: deploy Python apps as containers, run them via a dashboard or API.

This is the **v0 prototype**. It scaffolds apps from a zip or JSON body, builds a Docker image per app, runs them in isolated containers with resource limits, and stores runs + secrets in SQLite.

See `ROADMAP.md` for the full plan (v0 to v3) and `BRIEFING.md` for context.

## Requirements

- Docker 24+ with the daemon reachable (the container mounts `/var/run/docker.sock`)
- Port 3000 free on the host

## Quick start

```bash
docker compose up --build
```

Then open `http://localhost:3000`.

By default the container publishes `3000` on `127.0.0.1` only (local, no auth). To expose it externally, set `HOST_BIND=0.0.0.0` before `docker compose up`. Inside the container the server always binds to `0.0.0.0:3000` so the published port works regardless.

## Deploying an app

### JSON body (single file)

```bash
curl -X POST http://localhost:3000/api/apps \
  -H "Content-Type: application/json" \
  -d '{
    "code": "def run(name: str):\n    return {\"greeting\": f\"Hello, {name}!\"}\n",
    "manifest": {
      "name": "Hello",
      "description": "Simple hello world",
      "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
      "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
      "python_dependencies": [],
      "secrets_needed": [],
      "manifest_version": "1.0"
    }
  }'
```

### Zip upload (multi-file apps, e.g. OpenBlog)

```bash
curl -X POST http://localhost:3000/api/apps \
  -F "code=@openblog.zip" \
  -F 'manifest={"name":"OpenBlog","description":"AI blog pipeline","actions":{"generate":{"label":"Generate","inputs":[{"name":"url","type":"url","label":"URL","required":true}],"outputs":[{"name":"articles","type":"json","label":"Articles"}]}},"python_dependencies":["google-genai>=1.0"],"secrets_needed":["GEMINI_API_KEY"],"manifest_version":"2.0"}'
```

The zip should contain a file named `app.py` at the root (or a package importable as `app`). Each action in the manifest maps to a top-level function of the same name in `app.py`.

## Running an app

```bash
# Multi-action (v2.0 manifest)
curl -X POST http://localhost:3000/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -d '{"action": "generate", "inputs": {"url": "https://example.com"}}'

# Single-action (v1.0 manifest, action defaults to "run")
curl -X POST http://localhost:3000/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -d '{"inputs": {"name": "Floom"}}'
```

Runs are async. The response returns immediately with a `runId`. Poll for the result:

```bash
curl http://localhost:3000/api/apps/$APP_ID/runs/$RUN_ID
```

Status transitions: `pending` -> `running` -> `success` | `error` | `timeout`.

## Secrets

Secrets are injected into the container as environment variables at run time.

```bash
# Store
curl -X POST http://localhost:3000/api/secrets \
  -H "Content-Type: application/json" \
  -d '{"name": "GEMINI_API_KEY", "value": "sk-..."}'

# List (names only)
curl http://localhost:3000/api/secrets

# Delete
curl -X DELETE http://localhost:3000/api/secrets/GEMINI_API_KEY
```

In v0, secrets are stored as plain text in SQLite. Encryption arrives with auth in v2.

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `HOST_BIND` | `127.0.0.1` | Host interface the compose file publishes the port on |
| `BIND_HOST` | `127.0.0.1` (dev) / `0.0.0.0` (container) | Interface the Hono server binds to |
| `PORT` | `3000` | Port the server listens on |
| `DATA_DIR` | `/data` | Where SQLite + app code live |
| `RUNNER_MEMORY` | `512m` | Memory cap per run container |
| `RUNNER_CPUS` | `1` | CPU cap per run container |
| `RUNNER_TIMEOUT` | `300000` | Run timeout in ms (5 minutes) |
| `RUNNER_NETWORK` | `bridge` | Docker network mode for run containers |
| `BUILD_TIMEOUT` | `600000` | Image build timeout in ms (10 minutes) |

## Development

Server:

```bash
cd server
npm install
npm run dev
```

Web:

```bash
cd web
npm install
npm run dev
```

The web dev server runs on `5173` and proxies `/api` to `3000`.

## API reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/apps` | Deploy (multipart zip or JSON body) |
| `GET` | `/api/apps` | List apps |
| `GET` | `/api/apps/:id` | Get app |
| `POST` | `/api/apps/:id` | Update app (redeploy) |
| `DELETE` | `/api/apps/:id` | Delete app |
| `POST` | `/api/apps/:id/run` | Run an action |
| `GET` | `/api/apps/:id/runs` | List runs |
| `GET` | `/api/apps/:id/runs/:runId` | Get run |
| `POST` | `/api/secrets` | Store secret |
| `GET` | `/api/secrets` | List secret names |
| `DELETE` | `/api/secrets/:name` | Delete secret |
| `GET` | `/api/health` | Health check |

## What v0 does not have

No auth, versioning, scheduling, MCP, public sharing, webhooks, folders, or templates gallery. See `ROADMAP.md` for v1+.
