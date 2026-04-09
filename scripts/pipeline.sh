#!/usr/bin/env bash
# pipeline.sh -- Full discovery-to-registration pipeline for Floom marketplace.
#
# Usage:
#   ./scripts/pipeline.sh [--limit N] [--min-stars N] [--min-score N] [--max N] [--dry-run]
#
# Defaults: --limit 100 --min-stars 5 --min-score 60 --max 50
#
# Steps:
#   1. Discover repos from GitHub
#   2. Analyze each candidate (clone, parse, score)
#   3. Generate wrappers for high-score repos
#   4. Register as hub entries on docker.floom.dev

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Default args
LIMIT=100
MIN_STARS=5
MIN_SCORE=60
MAX=50
DRY_RUN=""
EXTRA_ARGS=""

# Parse args
while [[ $# -gt 0 ]]; do
  case "$1" in
    --limit)    LIMIT="$2"; shift 2 ;;
    --min-stars) MIN_STARS="$2"; shift 2 ;;
    --min-score) MIN_SCORE="$2"; shift 2 ;;
    --max)      MAX="$2"; shift 2 ;;
    --dry-run)  DRY_RUN="--dry-run"; shift ;;
    *)          shift ;;
  esac
done

echo "============================================"
echo " Floom Marketplace Pipeline"
echo " limit=$LIMIT min-stars=$MIN_STARS min-score=$MIN_SCORE max=$MAX"
echo "============================================"
echo ""

# Step 1: Discover
echo ">>> Step 1: Discover repos"
npx tsx "$SCRIPT_DIR/discover-repos.ts" --limit "$LIMIT" --min-stars "$MIN_STARS"
echo ""

# Step 2: Analyze
echo ">>> Step 2: Analyze candidates"
npx tsx "$SCRIPT_DIR/analyze-repo.ts" --input "$SCRIPT_DIR/discovered-repos.json" --limit "$LIMIT"
echo ""

# Step 3: Generate wrappers
echo ">>> Step 3: Generate wrappers (score >= $MIN_SCORE)"
npx tsx "$SCRIPT_DIR/generate-wrapper.ts" --min-score "$MIN_SCORE" --input "$SCRIPT_DIR/discovered-repos.json"
echo ""

# Step 4: Register hub entries
echo ">>> Step 4: Register hub entries"
npx tsx "$SCRIPT_DIR/register-hub-entry.ts" --input "$SCRIPT_DIR/discovered-repos.json" --min-score "$MIN_SCORE" --max "$MAX" $DRY_RUN
echo ""

echo "============================================"
echo " Pipeline complete"
echo "============================================"

# Summary
TOTAL=$(python3 -c "import json; d=json.load(open('$SCRIPT_DIR/discovered-repos.json')); print(len(d))" 2>/dev/null || echo "?")
ANALYZED=$(python3 -c "import json; d=json.load(open('$SCRIPT_DIR/discovered-repos.json')); print(sum(1 for r in d if r['status'] in ['analyzed','wrapped','registered']))" 2>/dev/null || echo "?")
REGISTERED=$(python3 -c "import json; d=json.load(open('$SCRIPT_DIR/discovered-repos.json')); print(sum(1 for r in d if r['status']=='registered'))" 2>/dev/null || echo "?")

echo "Total discovered: $TOTAL"
echo "Analyzed: $ANALYZED"
echo "Registered: $REGISTERED"
