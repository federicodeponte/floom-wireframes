import Docker from 'dockerode';
import { existsSync } from 'node:fs';
import { db } from '../db.js';
import { buildAppImage } from './docker.js';
import { normalizeManifest, ManifestError } from './manifest.js';
import { importFromGithub, parseRepoSpec, GithubImportError } from './github-import.js';
import type { NormalizedManifest } from '../types.js';

/**
 * Image auto-heal service.
 *
 * Problem (2026-04-10 incident): `docker image prune -a -f` removes every
 * tagged image that isn't referenced by a *running* container. floom-app-*
 * images only have containers in flight for seconds at a time, so between
 * runs they're all "unused" by Docker's definition and get wiped. The HTTP
 * health check still returns 200 because dispatch still succeeds; the
 * container-create failure happens asynchronously after dispatch.
 *
 * Defense: check every active app's image on boot, rebuild anything missing
 * from the code on disk (primary) or re-import from source_url (fallback).
 */

const docker = new Docker();

export interface HealSummary {
  checked: number;
  missing: number;
  healed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  details: HealDetail[];
}

export interface HealDetail {
  appId: string;
  name: string;
  image: string | null;
  outcome: 'present' | 'healed' | 'failed' | 'skipped';
  reason: string;
  durationMs: number;
}

interface AppRow {
  id: string;
  name: string;
  docker_image: string | null;
  code_path: string;
  current_version: number;
  manifest: string;
  source_url: string | null;
  workspace_id: string | null;
}

/**
 * Check whether a Docker image exists on the host.
 * Returns true if present, false if 404 or any other inspect error.
 */
async function imageExists(imageRef: string): Promise<boolean> {
  try {
    await docker.getImage(imageRef).inspect();
    return true;
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 404) return false;
    // Any other error: assume present so we don't accidentally rebuild
    // functioning apps because of a transient daemon hiccup.
    console.warn(
      `[heal] image inspect failed for ${imageRef} with non-404 status ${statusCode ?? '?'}: ${(err as Error).message}. Treating as present.`,
    );
    return true;
  }
}

/**
 * Simple concurrency-limited runner. Runs `fn(item)` over `items` with at
 * most `limit` in flight at a time. Preserves result ordering.
 */
async function runWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Parse the manifest JSON stored on an app row. Returns null if unparseable.
 */
function parseStoredManifest(row: AppRow): NormalizedManifest | null {
  try {
    const raw = JSON.parse(row.manifest);
    return normalizeManifest(raw);
  } catch (err) {
    if (err instanceof ManifestError) {
      console.error(`[heal] app ${row.id} has an invalid stored manifest: ${err.message}`);
    } else {
      console.error(`[heal] app ${row.id} manifest JSON parse failed: ${(err as Error).message}`);
    }
    return null;
  }
}

/**
 * Rebuild a single app's image from its on-disk code_path. Updates the DB row
 * if the tag changed (e.g., after a version bump during import fallback).
 */
async function rebuildFromDisk(row: AppRow): Promise<HealDetail> {
  const startedAt = Date.now();
  const manifest = parseStoredManifest(row);
  if (!manifest) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: 'stored manifest could not be parsed',
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    const { tag } = await buildAppImage(row.id, row.code_path, manifest, row.current_version);

    // Update the app row only if the tag changed (it usually matches).
    if (tag !== row.docker_image) {
      db.prepare(
        `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(tag, row.id);
    } else {
      // Still flip status back to active in case it had been marked failed
      // by a previous run that couldn't find the image.
      db.prepare(
        `UPDATE apps SET status = 'active', updated_at = datetime('now') WHERE id = ? AND status != 'active'`,
      ).run(row.id);
    }

    // Make sure the version row exists and points at the fresh tag. For heals
    // we only touch the row that matches current_version -- older versions
    // stay whatever they were.
    const existingVersion = db
      .prepare('SELECT id FROM app_versions WHERE app_id = ? AND version = ?')
      .get(row.id, row.current_version) as { id: string } | undefined;
    if (existingVersion) {
      db.prepare(
        'UPDATE app_versions SET docker_image = ?, code_path = ? WHERE id = ?',
      ).run(tag, row.code_path, existingVersion.id);
    }

    return {
      appId: row.id,
      name: row.name,
      image: tag,
      outcome: 'healed',
      reason: `rebuilt from ${row.code_path}`,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: `build from disk failed: ${(err as Error).message}`,
      durationMs: Date.now() - startedAt,
    };
  }
}

/**
 * Re-import an app from its source_url. Used only when code_path is missing
 * on disk. Deletes the old app row and creates a new one -- callers should
 * treat this as a last-resort.
 *
 * NOTE: this path is rare. code_path lives under /data/apps which is a
 * persistent volume; only a volume wipe would trigger this branch.
 */
async function reimportFromSource(row: AppRow): Promise<HealDetail> {
  const startedAt = Date.now();
  if (!row.source_url) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: 'code_path missing on disk and no source_url to re-import from',
      durationMs: Date.now() - startedAt,
    };
  }

  // Parse the source_url back into owner/name/branch/subPath.
  // Shape: https://github.com/<owner>/<name>[/tree/<branch>/<subPath>]
  let repoSpec: string;
  let branch: string | undefined;
  let subPath: string | undefined;
  try {
    const url = new URL(row.source_url);
    if (url.hostname !== 'github.com') {
      throw new Error(`unsupported source host ${url.hostname}`);
    }
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length < 2) throw new Error('invalid github URL shape');
    repoSpec = `${segs[0]}/${segs[1]}`;
    if (segs[2] === 'tree' && segs.length >= 4) {
      branch = segs[3];
      subPath = segs.slice(4).join('/') || undefined;
    }
    // Validate with parseRepoSpec (also throws on junk input).
    parseRepoSpec(repoSpec, branch, subPath);
  } catch (err) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: `could not parse source_url: ${(err as Error).message}`,
      durationMs: Date.now() - startedAt,
    };
  }

  if (!row.workspace_id) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: 'app has no workspace_id; cannot re-import',
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    // importFromGithub creates a NEW app row. Swap the old row out in a
    // transaction so the published slug / workspace / labels survive.
    const newRow = await importFromGithub({
      repo: repoSpec,
      branch,
      path: subPath,
      workspaceId: row.workspace_id,
    });

    // Point the old row at the new image + code_path, then remove the new
    // row so existing references (runs, schedules, published slug) stay
    // intact. This is hacky but safe because the new row was just created
    // and has no dependents.
    db.transaction(() => {
      db.prepare(
        `UPDATE apps SET docker_image = ?, code_path = ?, current_version = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(newRow.docker_image, newRow.code_path, newRow.current_version, row.id);
      db.prepare('UPDATE app_versions SET app_id = ? WHERE app_id = ?').run(row.id, newRow.id);
      db.prepare('DELETE FROM apps WHERE id = ?').run(newRow.id);
    })();

    return {
      appId: row.id,
      name: row.name,
      image: newRow.docker_image,
      outcome: 'healed',
      reason: `re-imported from ${row.source_url}`,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const detail =
      err instanceof GithubImportError && err.detail ? `: ${err.detail}` : '';
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'failed',
      reason: `re-import failed: ${(err as Error).message}${detail}`,
      durationMs: Date.now() - startedAt,
    };
  }
}

/**
 * Heal a single app if its image is missing. Returns the outcome.
 */
async function healOneApp(row: AppRow): Promise<HealDetail> {
  if (!row.docker_image) {
    return {
      appId: row.id,
      name: row.name,
      image: null,
      outcome: 'skipped',
      reason: 'docker_image is NULL (never built)',
      durationMs: 0,
    };
  }

  const present = await imageExists(row.docker_image);
  if (present) {
    return {
      appId: row.id,
      name: row.name,
      image: row.docker_image,
      outcome: 'present',
      reason: 'image inspect OK',
      durationMs: 0,
    };
  }

  // Image is missing. Prefer on-disk rebuild; fall back to github re-import.
  if (row.code_path && existsSync(row.code_path)) {
    console.log(
      `[heal] ${row.name} (${row.id}) image ${row.docker_image} missing; rebuilding from ${row.code_path}`,
    );
    return rebuildFromDisk(row);
  }

  console.log(
    `[heal] ${row.name} (${row.id}) image ${row.docker_image} missing and code_path ${row.code_path} absent; trying re-import from ${row.source_url ?? '(no source_url)'}`,
  );
  return reimportFromSource(row);
}

/**
 * Walk every active app and heal any that have a missing Docker image.
 * Builds are rate-limited to `concurrency` in flight to keep from thrashing
 * the daemon and disk. Returns a summary usable for logs, health endpoints,
 * and CLI scripts.
 *
 * This function is safe to run repeatedly; apps with present images are
 * no-ops (just one inspect call each).
 */
export async function healMissingAppImages(
  options: { concurrency?: number } = {},
): Promise<HealSummary> {
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const started = Date.now();

  const rows = db
    .prepare(
      `SELECT id, name, docker_image, code_path, current_version, manifest, source_url, workspace_id
       FROM apps
       WHERE status IN ('active', 'failed') AND docker_image IS NOT NULL`,
    )
    .all() as AppRow[];

  console.log(`[heal] checking ${rows.length} apps (concurrency=${concurrency})`);

  // First pass: cheap, parallel inspect calls. This splits rows into
  // already-present (no work) vs missing (needs rebuild). Dockerode inspect
  // is cheap so we don't bother limiting this pass.
  const missing: AppRow[] = [];
  const details: HealDetail[] = [];
  await Promise.all(
    rows.map(async (row) => {
      if (!row.docker_image) {
        details.push({
          appId: row.id,
          name: row.name,
          image: null,
          outcome: 'skipped',
          reason: 'docker_image is NULL',
          durationMs: 0,
        });
        return;
      }
      const present = await imageExists(row.docker_image);
      if (present) {
        details.push({
          appId: row.id,
          name: row.name,
          image: row.docker_image,
          outcome: 'present',
          reason: 'image inspect OK',
          durationMs: 0,
        });
      } else {
        missing.push(row);
      }
    }),
  );

  if (missing.length === 0) {
    console.log(`[heal] all ${rows.length} app images present, nothing to do`);
    return {
      checked: rows.length,
      missing: 0,
      healed: 0,
      failed: 0,
      skipped: details.filter((d) => d.outcome === 'skipped').length,
      durationMs: Date.now() - started,
      details,
    };
  }

  console.log(
    `[heal] ${missing.length}/${rows.length} images missing; rebuilding with concurrency=${concurrency}`,
  );

  // Second pass: rebuild, rate-limited. Each rebuild is CPU+disk heavy
  // (docker build, pip install) so keep it to `concurrency` in flight.
  const healResults = await runWithLimit(missing, concurrency, async (row) => {
    const result = await healOneApp(row);
    if (result.outcome === 'healed') {
      console.log(`[heal] OK ${result.name} (${result.appId}) in ${result.durationMs}ms`);
    } else if (result.outcome === 'failed') {
      console.error(
        `[heal] FAIL ${result.name} (${result.appId}) after ${result.durationMs}ms: ${result.reason}`,
      );
    }
    return result;
  });
  details.push(...healResults);

  const summary: HealSummary = {
    checked: rows.length,
    missing: missing.length,
    healed: details.filter((d) => d.outcome === 'healed').length,
    failed: details.filter((d) => d.outcome === 'failed').length,
    skipped: details.filter((d) => d.outcome === 'skipped').length,
    durationMs: Date.now() - started,
    details,
  };

  console.log(
    `[heal] done in ${summary.durationMs}ms: checked=${summary.checked} missing=${summary.missing} healed=${summary.healed} failed=${summary.failed} skipped=${summary.skipped}`,
  );
  return summary;
}

/**
 * Heal only a specific app (used by the /api/monitoring/canary/run endpoint
 * and the canary deep-health path when it finds a single missing image).
 */
export async function healApp(appId: string): Promise<HealDetail> {
  const row = db
    .prepare(
      `SELECT id, name, docker_image, code_path, current_version, manifest, source_url, workspace_id
       FROM apps
       WHERE id = ?`,
    )
    .get(appId) as AppRow | undefined;
  if (!row) {
    return {
      appId,
      name: '(unknown)',
      image: null,
      outcome: 'failed',
      reason: 'app not found',
      durationMs: 0,
    };
  }
  return healOneApp(row);
}
