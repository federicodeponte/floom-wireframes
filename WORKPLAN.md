# Floom Docker — Full Build Plan

## Goal
Ship the complete Company OS product. Every feature discussed, fully implemented, tested, deployed.

## Phase 1: Fix + verify current state (MUST DO FIRST)
- [x] Build + deploy latest code (UX restructure, Node.js, test/prod, public streaming, all features)
- [ ] Enable feedback on OpenBlog (manifest + app.py + redeploy)
- [ ] Deploy Node.js test app, verify it works
- [ ] Full 37-point API test
- [ ] Full UI visual test (screenshots of every page/feature)
- [ ] Fix any bugs found

## Phase 2: Smart input parsing
- [ ] Platform-level file parsing: CSV→JSON, HTML→text, PDF→text, JSON→passthrough
- [ ] New manifest input options: `accept` file types + `parse_to` format
- [ ] Update OpenBlog refresh to accept file uploads (not just raw JSON textarea)
- [ ] Test with CSV, HTML, PDF uploads

## Phase 3: Workspaces
- [ ] workspaces table (id, name, slug, icon, created_at)
- [ ] workspace_id on: apps, secrets, folders
- [ ] Default workspace created on first boot
- [ ] Workspace CRUD API (/api/workspaces)
- [ ] Workspace switcher in nav (dropdown, persists in cookie/localStorage)
- [ ] All queries filtered by active workspace
- [ ] Per-workspace MCP endpoints (/mcp/:workspaceSlug)
- [ ] Per-workspace secrets isolation
- [ ] Migration: assign all existing apps/secrets/folders to default workspace
- [ ] Test: create 2 workspaces, deploy apps in each, verify isolation

## Phase 4: Knowledge system
- [ ] workspace_documents table (id, workspace_id, name, content_type, raw_text, created_at)
- [ ] Document upload API (POST /api/workspaces/:id/documents, accept MD/PDF/HTML/CSV/JSON/TXT)
- [ ] Text extraction: PDF→text (pdf-parse), HTML→text (strip tags), CSV→JSON, MD/TXT→passthrough
- [ ] Documents management UI (upload, list, delete, preview)
- [ ] Runtime injection: load workspace documents, pass as _knowledge dict to app functions
- [ ] App manifest: optional knowledge_enabled: true flag
- [ ] Test: upload brand guidelines doc, run OpenBlog, verify it uses the context

## Phase 5: OAuth connections
- [ ] oauth_providers table (admin-configured: client_id, client_secret, auth/token URLs)
- [ ] oauth_connections table (workspace-scoped: access_token, refresh_token, expires_at)
- [ ] Pre-configured provider templates (Google, Slack, GitHub, Microsoft, Notion, HubSpot)
- [ ] OAuth flow: /api/oauth/:provider/connect → consent screen → callback → tokens stored
- [ ] Token auto-refresh (background job, check every 5 min)
- [ ] Runtime injection: auto-inject fresh OAuth tokens as env vars (e.g., GMAIL_ACCESS_TOKEN)
- [ ] UI: Settings → Connections tab with "Connect" buttons per provider
- [ ] UI: AppDetail auto-suggests OAuth connection when secrets_needed matches a provider
- [ ] Admin: provider setup UI (enter client_id + client_secret)
- [ ] Test: connect Gmail, deploy an app that reads Gmail, verify token injection

## Phase 6: Final polish + stress test
- [ ] Update all docs (README, writing-apps, self-hosting, roadmap) with workspaces + knowledge
- [ ] Full API test (every endpoint, every feature, every edge case)
- [ ] Full UI test (every page, every interaction, screenshots)
- [ ] Deploy 3+ apps (OpenBlog Python, Node.js test, one more) across 2 workspaces
- [ ] Test workspace switching, MCP per workspace, knowledge injection
- [ ] Stress test: concurrent runs, large file uploads, long-running apps
- [ ] Fix all bugs found
- [ ] Final deploy + verify on docker.floom.dev

## Status tracking
Update this file as each item completes. Check off items with [x].
