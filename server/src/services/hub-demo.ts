import { db, HUB_DEMO_WORKSPACE_ID } from '../db.js';
import type { AppRecord, HubEntryRecord } from '../types.js';
import {
  GithubImportError,
  importFromGithub,
  parseManifestUrl,
} from './github-import.js';

/**
 * Result of a successful demo import. app_id points to the row in the shared
 * hub-demos workspace; try_url is the hash route visitors see when they click
 * "Run" on a hub card.
 */
export interface HubDemoResult {
  app_id: string;
  try_url: string;
}

/**
 * In-memory lock: prevents two concurrent backfill attempts from racing on
 * the same hub entry and creating two demo apps. The promise is the in-flight
 * import so parallel callers can await the same work. Cleared when the import
 * settles (success or failure), so the next refresh can retry.
 */
const inFlight = new Map<string, Promise<HubDemoResult | null>>();

function buildTryUrl(slug: string): string {
  // Hash route for the SPA's PublicRun page. The frontend resolves this
  // relative to the current origin so it works for any reverse-proxy setup.
  return `/#/p/${slug}`;
}

/**
 * Return the currently-recorded demo for a hub entry if it still exists and
 * has a published slug. Anything stale returns null so the caller re-imports.
 */
function getExistingDemo(entry: HubEntryRecord): HubDemoResult | null {
  if (!entry.demo_app_id) return null;
  const app = db
    .prepare('SELECT * FROM apps WHERE id = ?')
    .get(entry.demo_app_id) as AppRecord | undefined;
  if (!app) return null;
  if (app.status !== 'active') return null;
  if (!app.published_slug || !app.public_access) return null;
  return { app_id: app.id, try_url: buildTryUrl(app.published_slug) };
}

/**
 * Generate a short, URL-friendly published slug for a hub demo app. Uses the
 * hub entry's own slug as the base (so the resulting run page URL matches the
 * marketplace card) plus 6 random chars for collision safety.
 */
function buildPublishedSlug(hubSlug: string): string {
  const base = hubSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  const rand = Array.from({ length: 6 }, () =>
    '23456789abcdefghjkmnpqrstuvwxyz'[Math.floor(Math.random() * 30)],
  ).join('');
  return `${base}-${rand}`;
}

/**
 * Publish the given app: set public_access=1 and generate a slug if it
 * doesn't already have one. Mirrors POST /api/apps/:id/publish but runs
 * inline so we don't have to go back through HTTP.
 */
function publishDemoApp(appId: string, hubSlug: string): string {
  const row = db
    .prepare('SELECT * FROM apps WHERE id = ?')
    .get(appId) as AppRecord | undefined;
  if (!row) throw new Error(`publishDemoApp: app ${appId} not found`);

  let slug = row.published_slug;
  if (!slug) {
    // Retry a few times in case of slug collision. The unique index on
    // published_slug will throw, and we just try again with new random chars.
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = buildPublishedSlug(hubSlug);
      try {
        db.prepare(
          `UPDATE apps SET published_slug = ?, public_access = 1, updated_at = datetime('now') WHERE id = ?`,
        ).run(candidate, appId);
        slug = candidate;
        break;
      } catch (err) {
        if (attempt === 4) throw err;
      }
    }
    if (!slug) throw new Error('publishDemoApp: failed to allocate slug');
  } else {
    db.prepare(
      `UPDATE apps SET public_access = 1, updated_at = datetime('now') WHERE id = ?`,
    ).run(appId);
  }
  return slug;
}

/**
 * Import (or reuse) the demo app for a hub entry and publish it.
 *
 * This is the heart of the auto-deploy flow: called on hub entry creation,
 * on startup backfill, and on manual refresh. Returns the try_url and
 * app_id on success, or null if the import failed gracefully (logged).
 *
 * Safe to call concurrently: concurrent calls for the same entry await a
 * single shared import promise. Failures do NOT mark the entry permanently
 * broken; the next refresh call will retry.
 */
export async function ensureHubEntryDemo(
  entry: HubEntryRecord,
  opts: { force?: boolean } = {},
): Promise<HubDemoResult | null> {
  if (!opts.force) {
    const existing = getExistingDemo(entry);
    if (existing) return existing;
  }

  // Skip known-private entries cleanly. An anonymous fetch to a private
  // repo would just 404 on every backfill pass, which clutters the logs
  // and makes real failures harder to spot. is_private=1 is set by either
  // the db.ts one-time correction block or manually via PATCH /api/hub/:id.
  if (entry.is_private === 1) {
    console.log(
      `[hub-demo] ${entry.slug}: skipped (is_private=1, upstream repo is not publicly fetchable)`,
    );
    return null;
  }

  // De-duplicate concurrent calls for the same entry.
  const running = inFlight.get(entry.id);
  if (running) return running;

  const work = (async (): Promise<HubDemoResult | null> => {
    const ref = parseManifestUrl(entry.manifest_url);
    if (!ref) {
      console.warn(
        `[hub-demo] ${entry.slug}: manifest_url is not a raw.githubusercontent.com URL, skipping auto-deploy: ${entry.manifest_url}`,
      );
      return null;
    }

    try {
      const app = await importFromGithub({
        repo: `${ref.owner}/${ref.name}`,
        branch: ref.branch,
        path: ref.subPath,
        workspaceId: HUB_DEMO_WORKSPACE_ID,
      });

      const slug = publishDemoApp(app.id, entry.slug);
      const tryUrl = buildTryUrl(slug);

      db.prepare(
        'UPDATE hub_entries SET demo_app_id = ?, try_url = ? WHERE id = ?',
      ).run(app.id, tryUrl, entry.id);

      console.log(
        `[hub-demo] ${entry.slug}: deployed as ${app.id}, published at ${tryUrl}`,
      );
      return { app_id: app.id, try_url: tryUrl };
    } catch (err) {
      if (err instanceof GithubImportError) {
        console.warn(
          `[hub-demo] ${entry.slug}: import failed (${err.status}) ${err.message}${err.detail ? ' | ' + err.detail : ''}`,
        );
      } else {
        console.error(`[hub-demo] ${entry.slug}: unexpected error during import`, err);
      }
      return null;
    }
  })();

  inFlight.set(entry.id, work);
  try {
    return await work;
  } finally {
    inFlight.delete(entry.id);
  }
}

/**
 * Iterate all hub entries and auto-deploy any that don't have a working
 * demo yet. Runs serially so we don't overload the Docker daemon during
 * startup (each build can consume a chunk of CPU and memory).
 *
 * Called from server startup. Fires and forgets; errors are logged.
 */
export async function backfillHubDemos(): Promise<{
  attempted: number;
  succeeded: number;
  skipped: number;
}> {
  const rows = db
    .prepare('SELECT * FROM hub_entries ORDER BY featured DESC, created_at ASC')
    .all() as HubEntryRecord[];

  let attempted = 0;
  let succeeded = 0;
  let skipped = 0;

  for (const row of rows) {
    const existing = getExistingDemo(row);
    if (existing) {
      // Make sure try_url is populated on the row itself in case the app was
      // already published before we added the demo_app_id column.
      if (!row.try_url) {
        db.prepare('UPDATE hub_entries SET try_url = ? WHERE id = ?').run(
          existing.try_url,
          row.id,
        );
      }
      skipped++;
      continue;
    }

    attempted++;
    const result = await ensureHubEntryDemo(row);
    if (result) succeeded++;
  }

  console.log(
    `[hub-demo] backfill complete: ${succeeded}/${attempted} succeeded, ${skipped} already had demos`,
  );
  return { attempted, succeeded, skipped };
}
