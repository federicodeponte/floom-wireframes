# Floom Docker — Self-Hosted Deployment Platform

## What is this?

A single Docker container that lets you deploy Python apps with auto-generated UI, API, and scheduling. No external services. No Clerk, no Convex, no E2B, no Vercel. Just `docker run floom`.

## Why?

The current Floom (floomhq/floom) depends on Convex, Clerk, E2B, Vercel, Cloudflare R2, Resend. Too many moving parts for self-hosting. This version strips everything down to one container that just works.

## Core Architecture

```
docker run -p 3000:3000 -v floom-data:/data floomhq/floom-docker
```

### Stack
- **Web framework**: Next.js or Hono/Express (lightweight)
- **Database**: SQLite (stored in /data volume)
- **Auth**: Simple email/password or API key (no Clerk)
- **Execution**: Docker-in-Docker or subprocess with venv isolation
- **File storage**: Local filesystem (/data/uploads)
- **Scheduling**: Built-in cron (node-cron or similar)

### What it does
1. User deploys a Python app (upload code + manifest via API or UI)
2. Floom installs dependencies in an isolated environment
3. App gets: auto-generated UI (from manifest inputs/outputs), REST API endpoint, optional cron schedule
4. App runs in a container/sandbox, returns results
5. Published apps get a shareable URL

### What it doesn't do (v1)
- No multi-tenant (one instance = one user/team)
- No AI-powered creation (that's Product B, Vlad's prototype)
- No billing/payments
- No custom domains (just localhost:3000/apps/my-app)

## Key Principles
- **One container**: everything runs in one Docker image
- **Zero external deps**: no API keys needed, no cloud services
- **Data portable**: SQLite + files in a mounted volume, back up by copying the folder
- **Simple auth**: API key for programmatic access, basic login for UI
- **Docker-based execution**: apps run in isolated Docker containers with their own dependencies (solves the dependency hell Vlad had with E2B)

## MVP Features
- [ ] Deploy Python app via API (upload code + manifest)
- [ ] Auto-generate UI from manifest (inputs → form, outputs → display)
- [ ] REST API per app (/api/apps/:id/run)
- [ ] Cron scheduling
- [ ] App versioning (deploy new version, rollback)
- [ ] Simple dashboard (list apps, run them, see history)
- [ ] Docker-based execution (each app runs in its own container)
- [ ] MCP endpoint per app (for agent access)
- [ ] Secrets management (env vars per app)

## Future (if adoption)
- Public marketplace of apps
- Cloud-hosted version (floom.dev)
- Team/org support
- Custom domains
- OAuth integrations (Google, Slack)

## Relationship to floomhq/floom
- floomhq/floom = the current Convex/Clerk/E2B cloud product (may evolve into Product B with Vlad)
- floomhq/floom-docker = self-hosted, zero-dependency version (this repo, Product A)
- They share the concept (deploy Python → get UI + API) but share no code

## Getting Started (for the developer building this)
1. Read this briefing
2. Scaffold: `npx create-next-app floom-docker` or equivalent
3. Add SQLite (better-sqlite3)
4. Add Docker execution (dockerode)
5. Build the deploy API endpoint first
6. Then the auto-UI
7. Then scheduling
8. Package as a Dockerfile
