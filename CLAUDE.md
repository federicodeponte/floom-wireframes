# floom-docker -- operator notes

> **WARNING: Do NOT use `docker image prune -a` on this server while `floom-app-*` images exist.** Those images are tagged but only have a running container for seconds at a time (the duration of a single run), which makes Docker consider them "unused" between runs. `-a` will remove them all in one shot. On 2026-04-10 this happened in production and wiped 32 user app images; detection took ~18 hours because the shallow `/api/health` endpoint still returned 200 (dispatch succeeds, the container-create failure happens asynchronously afterward).
>
> **Safe alternatives:**
> - `docker image prune` (no `-a`) removes only dangling `<none>` layers, never tagged images.
> - `scripts/safe-docker-cleanup.sh` wraps the common cleanup modes and refuses `-a` / `system prune` / `builder prune` while floom-app-* images exist.
> - To recover from an accidental wipe: `cd /opt/floom-docker && npm --prefix server run rebuild:apps` (hits `POST /api/monitoring/heal-images` against the running instance).

## Architecture, briefly

- `server/` is a Hono + better-sqlite3 API that builds Docker images per user app and runs them on demand via dockerode.
- `web/` is the Vite/React frontend served as static files by the same Hono process.
- All state lives under `/data` inside the container (SQLite DB + per-app code dirs under `/data/apps/<id>/v<n>/`). The host mounts it as the `floom-docker_floom-data` named volume.
- The Docker socket is mounted into the container so the server can build and run images on the host daemon.
- Each user app has a tagged image named `floom-app-<app_id>:v<n>`. The DB stores the tag on `apps.docker_image` and `app_versions.docker_image`.

## Auto-heal on boot (2026-04 defense)

`server/src/services/image-heal.ts` exposes `healMissingAppImages()`. It's invoked via `setImmediate` after `startMonitor()` in `server/src/index.ts`, so it runs in parallel with normal request handling on every server start.

- Query all active apps with a non-null `docker_image`.
- `docker.getImage(tag).inspect()` each one. If it throws 404, the image is missing.
- Missing: prefer rebuild from `code_path` on disk (which always lives under `/data/apps/<id>/v<n>/` and contains the Dockerfile), fall back to re-importing from `source_url` via `importFromGithub()`.
- Rate-limited to 3 concurrent builds (semaphore in `runWithLimit`). Each build is CPU and disk heavy, and the host only has 16 cores.
- Logs every heal attempt. Returns `{ checked, missing, healed, failed, skipped }`.

## Deep health check (canary)

`server/src/services/canary.ts` + `GET /api/health/deep` + `GET /api/monitoring/canary` + `POST /api/monitoring/canary/run`.

- Picks a simple canary app (via `HEALTH_CANARY_APP_ID` env var, or the first active app with no required file inputs and no secrets).
- Actually dispatches a run via the same `dispatchRun()` the HTTP route uses, waits up to 30s.
- Returns 200 only if `dispatch OK + container exits 0 + output >= 20 bytes`.
- Cached for 5 minutes so pollers don't hammer docker builds.
- The result is surfaced on the shallow `/api/health` endpoint too, so existing monitoring that polls `/api/health` automatically gets the deeper signal.
- If the canary finds its own image missing, it calls `healApp()` to rebuild before running. So the first deep health check after an image wipe is self-healing for the canary.

The Monitoring page renders the canary result as a new row at the top: "App dispatch → container exit" with a pass/fail light, last-run time, and a manual "Run now" button.

## One-shot recovery

```bash
cd /opt/floom-docker
npm --prefix server run rebuild:apps -- --base http://localhost:3150 --password "$AUTH_PASSWORD"
```

This calls `POST /api/monitoring/heal-images`, which in turn invokes `healMissingAppImages()` inside the server process. No restart required.

## Verification after a recovery

```bash
cd /opt/floom-docker
# 1. Deep health check: passes only if a real app runs end-to-end.
curl -sSL "http://localhost:3150/api/health/deep?force=1" | jq

# 2. Full workspace audit: actually run every app and classify the output.
AUTH_PASSWORD=... npm --prefix server run audit:runs -- --base http://localhost:3150
```

## Never, ever

- `docker image prune -a` on this host
- `docker system prune -a`
- `docker builder prune -a`
- `docker-compose down && docker-compose up` on the floom-docker stack (destroys state; use `docker restart floom-docker`)
- Run the server without mounting `/var/run/docker.sock`; the dockerode calls silently fail
