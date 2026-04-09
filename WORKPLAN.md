# Floom Docker — Build Plan

All phases shipped and verified at https://docker.floom.dev.

## Phase 1: Verify + fix baseline
- [x] Build + deploy latest code
- [x] Enable feedback on OpenBlog (manifest + app.py + redeploy)
- [x] Deploy Node.js test app, verify both actions work
- [x] Full 37-point API test — 37/37 pass
- [x] Fix bugs found — none

## Phase 2: Smart input parsing
- [x] Platform-level file parsing: CSV→JSON, HTML→text, PDF→text, JSON→passthrough
- [x] New manifest input options: `accept` file types + `parse_to` format
- [x] OpenBlog refresh accepts file uploads (not raw JSON textarea)
- [x] pdf-parse integrated with graceful fallback

## Phase 3: Workspaces
- [x] workspaces table (id, name, slug, icon)
- [x] workspace_id on apps, secrets, folders
- [x] Default workspace auto-created on first boot, existing data migrated
- [x] Workspace CRUD API (POST/GET/PATCH/DELETE /api/workspaces)
- [x] Workspace switcher in nav (cookie-based)
- [x] All queries filtered by active workspace
- [x] Per-workspace MCP endpoints (/mcp?workspace=slug and /mcp/:slug)

## Phase 4: Knowledge system
- [x] documents table (id, workspace_id, name, content_type, raw_text)
- [x] Document upload API with text extraction (MD, TXT, HTML, PDF, CSV, JSON)
- [x] Documents management UI (upload, list, preview, delete)
- [x] Runtime injection as `_knowledge` dict when `knowledge_enabled: true`
- [x] 10MB upload limit

## Phase 5: OAuth connections
- [x] oauth_providers table (pre-seeded: Google, Slack, GitHub, Microsoft, Notion)
- [x] oauth_connections table (workspace-scoped, access/refresh tokens)
- [x] OAuth flow: /api/oauth/:slug/connect → callback → token storage
- [x] Token auto-refresh (background job every 5 min)
- [x] Runtime injection: PROVIDER_ACCESS_TOKEN env vars
- [x] Connections UI with Connect/Disconnect
- [x] Admin configuration for client_id + client_secret

## Phase 6: Final comprehensive test
- [x] 61-point API test — 61/61 pass
- [x] All features verified: auth, CRUD, Node.js, secrets, streaming, versions,
      staging/promote, sharing, webhooks, labels/folders, scheduling, MCP,
      workspaces, knowledge, OAuth, feedback, logout

## Test Results Summary (2026-04-09)

**Total: 61/61 passed**

Every feature tested end-to-end against the live deployment:
- All authenticated endpoints (apps, secrets, folders, workspaces, documents, oauth)
- All public endpoints (public run + streaming, webhook triggers)
- MCP endpoint (both unscoped and workspace-scoped)
- Multi-action runs with streaming SSE logs
- Python + Node.js runtimes
- Staging → promote → rollback flow
- Feedback loops (parent_run_id chains with _previous_output injection)
- Workspace isolation (apps scoped correctly)
- Session logout with cookie clearing
