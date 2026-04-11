#!/usr/bin/env bash
#
# safe-docker-cleanup.sh -- guardrail wrapper around common docker cleanup
# commands. EXPLICITLY refuses `docker image prune -a`, `docker system prune -a`,
# and `docker builder prune -a` when any floom-app-* image exists on the host.
#
# Background: on 2026-04-10 a routine `docker image prune -a -f --filter "until=2h"`
# wiped every floom-docker user app image in one shot, because `-a` considers
# any tagged image not referenced by a *running* container as "unused".
# floom-app-* images only have containers in flight for seconds at a time, so
# between runs every app image was eligible. Detection took ~18 hours.
#
# Usage:
#   safe-docker-cleanup.sh dangling     # docker image prune (no -a)  -- safe
#   safe-docker-cleanup.sh containers   # docker container prune      -- safe
#   safe-docker-cleanup.sh networks     # docker network prune        -- safe
#   safe-docker-cleanup.sh volumes      # docker volume prune         -- safe (but asks)
#   safe-docker-cleanup.sh all-safe     # dangling + containers + networks
#
# Any attempt to invoke with "-a", "--all", "system", "builder" is refused.

set -euo pipefail

REFUSE() {
  echo "ERROR: $1" >&2
  echo "       Refusing to run prune -a while floom-app-* images exist." >&2
  echo "       Use 'docker image prune' (no -a) for dangling only, or specify" >&2
  echo "       explicit image IDs. To rebuild after an accidental wipe:" >&2
  echo "       cd /opt/floom-docker && npm --prefix server run rebuild:apps" >&2
  exit 2
}

# Count floom-app-* images. If any exist, block the dangerous flags.
FLOOM_APP_COUNT=$(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -c '^floom-app-' || true)

# Scan all args for forbidden flags.
for arg in "$@"; do
  case "$arg" in
    -a|--all)
      REFUSE "detected \"$arg\" flag (floom-app-* images: $FLOOM_APP_COUNT)"
      ;;
    system|builder)
      # docker system prune / docker builder prune are only safe without -a,
      # but we're being paranoid and blocking them entirely when app images
      # exist. You can always call docker directly if you really mean it.
      if [ "$FLOOM_APP_COUNT" -gt 0 ]; then
        REFUSE "detected \"$arg\" subcommand (floom-app-* images: $FLOOM_APP_COUNT)"
      fi
      ;;
  esac
done

MODE="${1:-help}"
shift || true

case "$MODE" in
  help|-h|--help)
    cat <<'EOF'
safe-docker-cleanup.sh -- safe Docker cleanup wrapper

Modes:
  dangling     Remove only dangling (<none>) images. Never touches tagged images.
  containers   Remove all stopped containers.
  networks     Remove all unused networks.
  volumes      Remove all unused volumes (prompts for confirmation).
  all-safe     Run dangling + containers + networks.
  status       Show host image/container counts, including floom-app-* tally.

Refused:
  Any flag containing -a / --all
  Any use of `docker system prune` or `docker builder prune` while
    floom-app-* images exist on the host.

Incident note: 2026-04-10, `docker image prune -a` wiped 32 user app images
because they're only referenced by a container for seconds per run. Between
runs, Docker considers them "unused". This wrapper exists to prevent that.
EOF
    ;;
  status)
    echo "=== safe-docker-cleanup.sh status ==="
    echo "floom-app-* images: $FLOOM_APP_COUNT"
    docker images --format 'table {{.Repository}}\t{{.Tag}}\t{{.Size}}' | head -20
    echo
    echo "dangling images: $(docker images -f "dangling=true" -q 2>/dev/null | wc -l)"
    echo "stopped containers: $(docker ps -a -f status=exited -q 2>/dev/null | wc -l)"
    ;;
  dangling)
    echo "[safe-cleanup] removing dangling images only (NO -a)..."
    docker image prune -f
    ;;
  containers)
    echo "[safe-cleanup] removing stopped containers..."
    docker container prune -f
    ;;
  networks)
    echo "[safe-cleanup] removing unused networks..."
    docker network prune -f
    ;;
  volumes)
    echo "[safe-cleanup] removing unused volumes (this can nuke data if a container"
    echo "               is stopped but still owns data). Continue? [y/N]"
    read -r answer
    [ "$answer" = "y" ] || [ "$answer" = "Y" ] || { echo "aborted"; exit 1; }
    docker volume prune -f
    ;;
  all-safe)
    echo "[safe-cleanup] running dangling + containers + networks..."
    docker image prune -f
    docker container prune -f
    docker network prune -f
    ;;
  *)
    echo "unknown mode: $MODE (try: safe-docker-cleanup.sh help)" >&2
    exit 1
    ;;
esac
