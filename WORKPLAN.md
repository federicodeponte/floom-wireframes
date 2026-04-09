# Floom Docker -- Build Plan

All phases shipped and verified at https://docker.floom.dev.

## Phase 1: Verify + fix baseline
- [x] Build + deploy latest code
- [x] Enable feedback on OpenBlog (manifest + app.py + redeploy)
- [x] Deploy Node.js test app, verify both actions work
- [x] Full 37-point API test -- 37/37 pass
- [x] Fix bugs found -- none

## Phase 2: Smart input parsing
- [x] Platform-level file parsing: CSV->JSON, HTML->text, PDF->text, JSON->passthrough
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
- [x] OAuth flow: /api/oauth/:slug/connect -> callback -> token storage
- [x] Token auto-refresh (background job every 5 min)
- [x] Runtime injection: PROVIDER_ACCESS_TOKEN env vars
- [x] Connections UI with Connect/Disconnect
- [x] Admin configuration for client_id + client_secret

## Phase 6: Final comprehensive test
- [x] 61-point API test -- 61/61 pass
- [x] All features verified: auth, CRUD, Node.js, secrets, streaming, versions,
      staging/promote, sharing, webhooks, labels/folders, scheduling, MCP,
      workspaces, knowledge, OAuth, feedback, logout

## Phase 7: Hub marketplace + GitHub import
- [x] hub_entries table with slug, name, source_url, manifest_url, category, deploy_count
- [x] Hub CRUD API (public GETs, admin POST/PATCH/DELETE)
- [x] GitHub one-click import: POST /api/apps/import/github
- [x] Hub UI at #/hub with category filters, search, one-click deploy

## Phase 8: Workflow runtime
- [x] workflows and workflow_runs tables
- [x] Workflow CRUD API (POST/GET/PATCH/DELETE /api/workflows)
- [x] DAG execution engine with 4 step types: app-call, http, transform, human-approval
- [x] Pause/resume on human-approval steps
- [x] Conditional step skipping
- [x] State propagation between steps via interpolation

## Phase 9: UX polish + repo imports
- [x] Radical UX simplification: 2-item nav, account menu, clean app detail
- [x] Frictionless feedback widget + custom branding
- [x] Subdirectory path support in GitHub import
- [x] Floom SDK compat shim (old cloud apps run unchanged)

## Phase 10: Marketplace + auto-demo
- [x] Auto-deploy demo apps for every marketplace entry in a shared hub-demos workspace
- [x] Live "Run" button on hub entries linking to /p/:slug demo
- [x] Background demo build on entry creation (non-blocking)
- [x] Refresh-demo endpoint for re-importing when upstream repo changes
- [x] Public page conversion elements (strong CTA, deploy count)

## Test Results Summary (2026-04-09)

**Total: 61/61 passed**

Every feature tested end-to-end against the live deployment:
- All authenticated endpoints (apps, secrets, folders, workspaces, documents, oauth)
- All public endpoints (public run + streaming, webhook triggers)
- MCP endpoint (both unscoped and workspace-scoped)
- Multi-action runs with streaming SSE logs
- Python + Node.js runtimes
- Staging -> promote -> rollback flow
- Feedback loops (parent_run_id chains with _previous_output injection)
- Workspace isolation (apps scoped correctly)
- Session logout with cookie clearing
