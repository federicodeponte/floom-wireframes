# Floom Docker -- Roadmap

## Shipped

- **App deployment** -- Deploy Python apps via JSON body (single file) or zip upload (multi-file)
- **Multi-action apps** -- v2.0 manifests with multiple entry points per app (generate, refresh, etc.)
- **9 output types** -- text, json, markdown, html, table, image, pdf, number, file, each with type-appropriate rendering and downloads
- **8 input types** -- text, textarea, url, number, enum, boolean, date, file
- **Real-time streaming logs** -- SSE endpoint streams container stdout/stderr during execution
- **Session-based auth** -- Password login with HMAC-signed cookies, 30-day TTL. Server refuses to start without AUTH_PASSWORD.
- **App versioning** -- Each deploy creates a new version. Version history preserved. Instant rollback to any previous version.
- **MCP endpoint** -- Streamable HTTP transport at `/mcp` with 5 tools (floom_list, floom_get, floom_run, floom_deploy, floom_update)
- **Cron scheduling** -- 5-field cron expressions with deduplication (skips if previous run still active)
- **Public sharing** -- Publish apps at `/p/:slug` URLs, accessible without auth, rate-limited to 10 runs/hour
- **Webhooks** -- Token-authenticated trigger URLs with sync (`?wait=N`, max 30s) and async modes, rate-limited to 10/hour
- **Global and per-app secrets** -- Stored in SQLite, injected as env vars at runtime
- **Labels** -- Tag apps with labels for filtering on the dashboard
- **Folders** -- Group apps into named folders with sort ordering
- **Feedback loops** -- Iterative refinement by feeding previous output + user feedback back to the action
- **Secrets management UI** -- Manage secrets from the settings page, not just the API
- **Run history** -- Every run logged with status, duration, action, inputs, outputs, trigger source
- **Docker isolation** -- Each run in its own container with configurable memory, CPU, timeout, and network limits
- **Auto-migrating schema** -- SQLite schema updates happen automatically on startup

## Next

- **Node.js / TypeScript runtime** -- Support `node` apps alongside Python
- **Streaming output** -- Progressive rendering of partial results as the app produces them
- **Custom Dockerfiles** -- Let apps specify system packages (apt) or a full custom Dockerfile
- **SMTP notifications** -- Email on run failure or scheduled run completion
- **Custom domains** -- Map a domain to a published app's `/p/:slug` page
- **Backup / restore** -- Export and import SQLite + app files as a single archive
- **Resource monitoring** -- Container stats, disk usage, run queue visibility in the dashboard
- **Templates gallery** -- Built-in starter apps deployable with one click

## Out of Scope

- **Multi-user / RBAC** -- Single-tenant by design. One password, one user.
- **Postgres** -- SQLite with WAL is sufficient for single-instance use.
- **Kubernetes / Swarm** -- Runs on a single Docker host. No orchestrator.
- **Non-Python/Node runtimes** (Go, Rust, etc.) -- Use custom Dockerfiles for these.
- **AI features** (code generation, manifest generation) -- Floom runs your code, it does not write it.
- **Billing / usage limits** -- Self-hosted, no metering.
