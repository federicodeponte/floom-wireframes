# Floom Marketplace Pipeline

Discovers open-source Python repos on GitHub, analyzes them, and registers them as hub entries on docker.floom.dev.

## Quick Start

```bash
# Full pipeline (default: 100 repos, min 5 stars, min score 60, max 50 registrations)
./scripts/pipeline.sh

# Seeding run (fewer, higher quality)
./scripts/pipeline.sh --limit 20 --min-stars 50 --min-score 60

# Dry run (no actual registration)
./scripts/pipeline.sh --limit 20 --min-stars 50 --dry-run
```

## Scripts

| Script | Purpose |
|--------|---------|
| `discover-repos.ts` | Search GitHub for candidate repos (topic/keyword search + floom.json code search) |
| `analyze-repo.ts` | Clone and analyze: find entry points, parse deps, score 0-100 |
| `generate-wrapper.ts` | Generate floom.json + app.py wrappers for high-score repos |
| `register-hub-entry.ts` | Register analyzed repos as hub entries via POST /api/hub |
| `pipeline.sh` | Orchestrates all 4 steps in sequence |

## Running Individual Steps

```bash
# Step 1: Discover
npx tsx scripts/discover-repos.ts --limit 100 --min-stars 5

# Step 2: Analyze
npx tsx scripts/analyze-repo.ts --limit 50

# Step 3: Generate wrappers (optional, only for repos that could run as Floom apps)
npx tsx scripts/generate-wrapper.ts --min-score 60

# Step 4: Register
npx tsx scripts/register-hub-entry.ts --min-score 60 --max 50
npx tsx scripts/register-hub-entry.ts --min-score 40 --max 50  # lower bar for catalog entries
```

## How It Works

1. **Discovery**: Searches GitHub via REST API for Python repos with topics like `cli-tool`, `automation`, `python-script`, `ai-agent`. Also searches for repos with `floom.json` via code search.

2. **Analysis**: Clones each repo to a temp dir, looks for entry points (`main.py`, `app.py`, `__main__.py`, or any .py with `def run/main/process/analyze/...`), parses requirements.txt, checks for env var usage, reads README. Scores 0-100.

3. **Wrapper Generation**: For repos scoring >= threshold, generates a `floom.json` manifest and `app.py` wrapper in `scripts/staging/`. These are reference files, not pushed to the repos.

4. **Registration**: Creates hub entries on docker.floom.dev. Repos WITHOUT floom.json get `manifest_url` = GitHub URL (no auto-demo build). Repos WITH floom.json get raw.githubusercontent.com URL (auto-demo builds on demand).

## Scoring

| Criterion | Points |
|-----------|--------|
| Has a clear entry function (def run/main/process/etc.) | 40 |
| Has requirements.txt | 10 |
| Has README with description (>30 chars) | 10 |
| Functions have type hints | 10 |
| Stars > 5 | 10 |
| No heavy GUI/ML deps (tkinter, pygame, tensorflow, torch) | 20 |
| **Has floom.json** | min 80 |

## Incrementality

- `discovered-repos.json` is the state file. Each run adds new repos, never duplicates.
- Status flow: `candidate` -> `analyzed` -> `wrapped` -> `registered`
- Repos already in the hub (by slug) are skipped during registration.
- Running the pipeline twice is safe and idempotent.

## Rate Limiting

- GitHub API: 2.5s delay between search queries, 1.5s between individual repo checks
- Hub registration: 2s delay between POST requests
- Max 50 registrations per run (configurable via --max)

## Files (gitignored)

- `scripts/discovered-repos.json` -- accumulated discovery state
- `scripts/staging/` -- generated wrapper files
