import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { APPS_DIR, db } from '../db.js';
import { newAppId, newVersionId } from '../lib/ids.js';
import { generateAppIconUrl } from '../lib/app-icon.js';
import { buildAppImage } from './docker.js';
import { ManifestError, normalizeManifest } from './manifest.js';
import type { AppRecord, NormalizedManifest } from '../types.js';

/**
 * Parsed and validated repo reference.
 */
export interface GithubRepoRef {
  owner: string;
  name: string;
  branch: string;
  /** Relative subdirectory inside the repo, empty string = repo root. */
  subPath: string;
}

export class GithubImportError extends Error {
  readonly status: number;
  readonly detail: string | undefined;
  readonly appId: string | undefined;

  constructor(
    message: string,
    status: number,
    opts: { detail?: string; appId?: string } = {},
  ) {
    super(message);
    this.name = 'GithubImportError';
    this.status = status;
    this.detail = opts.detail;
    this.appId = opts.appId;
  }
}

/**
 * Parse a loose repo spec (like "user/name", "github.com/user/name",
 * "https://github.com/user/name.git") into owner/name. Throws
 * GithubImportError(400) on invalid input.
 */
export function parseRepoSpec(
  repo: string,
  branch: string | undefined,
  path: string | undefined,
): GithubRepoRef {
  const normalized = repo
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/^github\.com\//, '')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
  const match = normalized.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (!match) {
    throw new GithubImportError(
      'Invalid repo format. Expected "user/name", "github.com/user/name", or a full GitHub URL.',
      400,
    );
  }
  const owner = match[1];
  const name = match[2];
  const resolvedBranch = branch && branch.trim() ? branch.trim() : 'main';

  let subPath = '';
  if (path !== undefined && path !== null && path !== '') {
    const p = String(path).trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (!p) {
      subPath = '';
    } else if (p.includes('\\') || p.split('/').some((seg) => seg === '..' || seg === '')) {
      throw new GithubImportError(
        '"path" must be a relative subdirectory (no "..", no leading/trailing slash)',
        400,
      );
    } else if (!/^[A-Za-z0-9._\-/]+$/.test(p)) {
      throw new GithubImportError(
        '"path" may only contain letters, digits, dashes, underscores, dots, and slashes',
        400,
      );
    } else {
      subPath = p;
    }
  }

  return { owner, name, branch: resolvedBranch, subPath };
}

/**
 * Parse a raw.githubusercontent.com manifest URL back into a GithubRepoRef.
 * Used by the hub-demo service to figure out which repo to import when all
 * it has is a `manifest_url` on the hub entry.
 */
export function parseManifestUrl(manifestUrl: string): GithubRepoRef | null {
  // Expected shape: https://raw.githubusercontent.com/<owner>/<name>/<branch>/<...>/floom.json
  try {
    const url = new URL(manifestUrl);
    if (url.hostname !== 'raw.githubusercontent.com') return null;
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length < 4) return null;
    const [owner, name, branch, ...rest] = segs;
    if (rest[rest.length - 1] !== 'floom.json') return null;
    const subPath = rest.slice(0, -1).join('/');
    return { owner, name, branch, subPath };
  } catch {
    return null;
  }
}

function flattenSingleFolder(dir: string): void {
  const entries = readdirSync(dir);
  if (entries.length !== 1) return;
  const sub = join(dir, entries[0]);
  if (!statSync(sub).isDirectory()) return;
  const subEntries = readdirSync(sub);
  for (const name of subEntries) {
    renameSync(join(sub, name), join(dir, name));
  }
  try {
    rmSync(sub, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

function ensureAppModule(dir: string): void {
  if (existsSync(join(dir, 'app.py'))) return;
  if (existsSync(join(dir, 'app', '__init__.py'))) return;
  if (existsSync(join(dir, 'main.py'))) {
    renameSync(join(dir, 'main.py'), join(dir, 'app.py'));
    return;
  }
  // Leave it; build will fail later with a clearer message.
}

/**
 * Import an app from a public GitHub repo that has a `floom.json` manifest
 * at the repo root (or under `path/` for monorepos). Shared between the
 * HTTP handler (POST /api/apps/import/github) and the hub-demo service.
 *
 * Returns the created AppRecord. Throws GithubImportError on failure with
 * an appropriate HTTP status and, when the row was already inserted, the
 * partial app_id so callers can clean up.
 */
export async function importFromGithub(params: {
  repo: string;
  branch?: string;
  path?: string;
  workspaceId: string;
}): Promise<AppRecord> {
  const ref = parseRepoSpec(params.repo, params.branch, params.path);

  const manifestUrl = ref.subPath
    ? `https://raw.githubusercontent.com/${ref.owner}/${ref.name}/${ref.branch}/${ref.subPath}/floom.json`
    : `https://raw.githubusercontent.com/${ref.owner}/${ref.name}/${ref.branch}/floom.json`;
  const zipUrl = `https://github.com/${ref.owner}/${ref.name}/archive/refs/heads/${ref.branch}.zip`;
  const sourceUrl = ref.subPath
    ? `https://github.com/${ref.owner}/${ref.name}/tree/${ref.branch}/${ref.subPath}`
    : `https://github.com/${ref.owner}/${ref.name}`;

  // 10-minute ceiling on the whole import: fetch + download + docker build.
  const controller = new AbortController();
  const overallTimeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);

  try {
    // 1. Fetch floom.json
    let manifestRes: Response;
    try {
      manifestRes = await fetch(manifestUrl, { signal: controller.signal });
    } catch (err) {
      throw new GithubImportError(
        `Failed to fetch manifest: ${(err as Error).message}`,
        502,
      );
    }
    if (manifestRes.status === 404) {
      throw new GithubImportError(
        `No floom.json at ${ref.subPath ? `${ref.subPath}/` : 'repo root for '}${ref.owner}/${ref.name}@${ref.branch}. Add a floom.json manifest to make it importable.`,
        400,
      );
    }
    if (manifestRes.status === 401 || manifestRes.status === 403) {
      throw new GithubImportError(
        `Repo ${ref.owner}/${ref.name} is private or requires authentication. GitHub auth for private repos is not yet supported.`,
        401,
      );
    }
    if (!manifestRes.ok) {
      throw new GithubImportError(
        `Failed to fetch manifest (HTTP ${manifestRes.status})`,
        502,
      );
    }

    let manifestRaw: unknown;
    try {
      manifestRaw = await manifestRes.json();
    } catch {
      throw new GithubImportError('floom.json is not valid JSON', 400);
    }

    let manifest: NormalizedManifest;
    try {
      manifest = normalizeManifest(manifestRaw);
    } catch (err) {
      const e = err as ManifestError;
      throw new GithubImportError(`Invalid manifest: ${e.message}`, 400);
    }

    // 2. Download the repo zip
    let zipRes: Response;
    try {
      zipRes = await fetch(zipUrl, { signal: controller.signal, redirect: 'follow' });
    } catch (err) {
      throw new GithubImportError(
        `Failed to download repo archive: ${(err as Error).message}`,
        502,
      );
    }
    if (zipRes.status === 404) {
      throw new GithubImportError(
        `Repo archive not found for ${ref.owner}/${ref.name}@${ref.branch}`,
        400,
      );
    }
    if (!zipRes.ok) {
      throw new GithubImportError(
        `Failed to download repo archive (HTTP ${zipRes.status})`,
        502,
      );
    }
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());

    // 3. Extract into a fresh app code dir
    const id = newAppId();
    const version = 1;
    const codeDir = join(APPS_DIR, id, `v${version}`);
    mkdirSync(codeDir, { recursive: true });

    try {
      // adm-zip 0.5.16 has zip slip protection built in.
      const zip = new AdmZip(zipBuf);
      if (!ref.subPath) {
        zip.extractAllTo(codeDir, true);
        flattenSingleFolder(codeDir);
        ensureAppModule(codeDir);
      } else {
        // Monorepo case: extract to a sibling staging dir on the SAME
        // filesystem as codeDir (so renameSync works), then move only the
        // subPath contents into codeDir.
        const stagingDir = mkdtempSync(join(APPS_DIR, id, 'staging-'));
        try {
          zip.extractAllTo(stagingDir, true);
          flattenSingleFolder(stagingDir);
          const sourceDir = join(stagingDir, ...ref.subPath.split('/'));
          if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
            throw new Error(
              `Path "${ref.subPath}" not found in repo ${ref.owner}/${ref.name}@${ref.branch}`,
            );
          }
          for (const entry of readdirSync(sourceDir)) {
            renameSync(join(sourceDir, entry), join(codeDir, entry));
          }
        } finally {
          rmSync(stagingDir, { recursive: true, force: true });
        }
        ensureAppModule(codeDir);
      }
    } catch (err) {
      rmSync(join(APPS_DIR, id), { recursive: true, force: true });
      throw new GithubImportError(
        `Failed to extract repo archive: ${(err as Error).message}`,
        400,
      );
    }

    // 4. Insert the app row, then build the image.
    const iconUrl = generateAppIconUrl(manifest.name);
    db.prepare(
      `INSERT INTO apps (id, name, description, manifest, status, code_path, current_version, workspace_id, source_url, icon_url)
       VALUES (?, ?, ?, ?, 'deploying', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      manifest.name,
      manifest.description,
      JSON.stringify(manifest),
      codeDir,
      version,
      params.workspaceId,
      sourceUrl,
      iconUrl,
    );

    try {
      const { tag } = await buildAppImage(id, codeDir, manifest, version);
      db.prepare(
        `UPDATE apps SET docker_image = ?, status = 'active', updated_at = datetime('now') WHERE id = ?`,
      ).run(tag, id);

      db.prepare(
        `INSERT INTO app_versions (id, app_id, version, code_path, docker_image) VALUES (?, ?, ?, ?, ?)`,
      ).run(newVersionId(), id, version, codeDir, tag);
    } catch (err) {
      const e = err as Error;
      db.prepare(
        `UPDATE apps SET status = 'failed', updated_at = datetime('now') WHERE id = ?`,
      ).run(id);
      throw new GithubImportError('Docker build failed', 400, {
        detail: e.message,
        appId: id,
      });
    }

    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRecord;
    return row;
  } finally {
    clearTimeout(overallTimeout);
  }
}
