import Docker from 'dockerode';
import { PassThrough } from 'node:stream';
import { writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NormalizedManifest } from '../types.js';
import { db } from '../db.js';

const docker = new Docker();

export const BUILD_TIMEOUT = Number(process.env.BUILD_TIMEOUT || 600_000);
export const RUNNER_TIMEOUT = Number(process.env.RUNNER_TIMEOUT || 300_000);
export const RUNNER_MEMORY = process.env.RUNNER_MEMORY || '512m';
export const RUNNER_CPUS = Number(process.env.RUNNER_CPUS || 1);
export const RUNNER_NETWORK = process.env.RUNNER_NETWORK || 'bridge';

// Parse memory strings like "512m", "2g", "1024" (bytes) into bytes.
function parseMemory(value: string): number {
  const match = value.trim().toLowerCase().match(/^(\d+)([kmg])?$/);
  if (!match) return 512 * 1024 * 1024;
  const num = Number(match[1]);
  const unit = match[2];
  if (unit === 'g') return num * 1024 * 1024 * 1024;
  if (unit === 'm') return num * 1024 * 1024;
  if (unit === 'k') return num * 1024;
  return num;
}

export const imageTag = (appId: string, version?: number) =>
  `floom-app-${appId}:${version ? `v${version}` : 'latest'}`;

/**
 * Returns the path to the bundled entrypoint for the given runtime.
 * In dev it lives in src/lib/; in prod it's copied to dist/lib/ by the
 * Dockerfile.
 */
function entrypointPath(runtime: 'python' | 'node' = 'python'): string {
  const filename = runtime === 'node' ? 'entrypoint.mjs' : 'entrypoint.py';
  const here = dirname(fileURLToPath(import.meta.url));
  // here is either .../server/src/services or .../server/dist/services
  const candidates = [
    join(here, '..', 'lib', filename),
    join(here, '..', '..', 'src', 'lib', filename),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error(`${filename} not found; checked: ${candidates.join(', ')}`);
}

/**
 * Returns the path to the bundled floom SDK compat shim for the given runtime.
 * Only python has a shim today; node returns null.
 */
function shimPath(runtime: 'python' | 'node'): string | null {
  if (runtime !== 'python') return null;
  const filename = 'floom_shim.py';
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', 'lib', filename),
    join(here, '..', '..', 'src', 'lib', filename),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  // Shim is optional; if missing, apps that don't use it still work.
  return null;
}

/**
 * Build a Python Dockerfile string.
 */
function buildPythonDockerfile(manifest: NormalizedManifest): string {
  const deps = manifest.python_dependencies || [];
  const pipInstall =
    deps.length > 0
      ? `RUN pip install --no-cache-dir ${deps.map((d) => `'${d.replace(/'/g, "\\'")}'`).join(' ')}`
      : '# no python dependencies';

  return `FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . /app/
${pipInstall}
ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python", "/app/_entrypoint.py"]
`;
}

/**
 * Build a Node.js Dockerfile string.
 */
function buildNodeDockerfile(): string {
  return `FROM node:22-slim
WORKDIR /app
COPY . /app/
RUN if [ -f package.json ]; then npm install --omit=dev; fi
ENV NODE_ENV=production
ENTRYPOINT ["node", "--experimental-strip-types", "/app/_entrypoint.mjs"]
`;
}

/**
 * If the user's code dir has no package.json and the manifest specifies
 * node_dependencies, generate one. If a package.json already exists, leave
 * it alone.
 */
function ensurePackageJson(
  codeDir: string,
  nodeDeps: Record<string, string>,
): void {
  const pkgPath = join(codeDir, 'package.json');
  if (existsSync(pkgPath)) return;
  if (Object.keys(nodeDeps).length === 0) return;

  const pkg = {
    name: 'floom-app',
    private: true,
    type: 'module',
    dependencies: nodeDeps,
  };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

/**
 * Generates a Dockerfile and entrypoint inside the app's code dir, then
 * builds the image. Returns {imageId, logs} on success, throws on failure.
 */
export async function buildAppImage(
  appId: string,
  codeDir: string,
  manifest: NormalizedManifest,
  version?: number,
): Promise<{ tag: string; logs: string }> {
  const runtime = manifest.runtime || 'python';

  if (runtime === 'node') {
    copyFileSync(entrypointPath('node'), join(codeDir, '_entrypoint.mjs'));
    ensurePackageJson(codeDir, manifest.node_dependencies || {});
    writeFileSync(join(codeDir, 'Dockerfile'), buildNodeDockerfile());
  } else {
    copyFileSync(entrypointPath('python'), join(codeDir, '_entrypoint.py'));
    // Inject the floom SDK compat shim so old cloud apps
    // (from floom import app, context) run unchanged. If the user already
    // ships a floom.py in their zip, leave it alone.
    const shim = shimPath('python');
    const userFloom = join(codeDir, 'floom.py');
    if (shim && !existsSync(userFloom)) {
      copyFileSync(shim, userFloom);
    }
    writeFileSync(join(codeDir, 'Dockerfile'), buildPythonDockerfile(manifest));
  }

  const tag = imageTag(appId, version);

  // Build the image. dockerode builds from a tar of the context dir.
  const stream = await docker.buildImage(
    { context: codeDir, src: ['.'] },
    { t: tag, rm: true, forcerm: true },
  );

  const logs: string[] = [];
  let buildError: Error | null = null;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      buildError = new Error(`Build timed out after ${BUILD_TIMEOUT}ms`);
      reject(buildError);
    }, BUILD_TIMEOUT);

    docker.modem.followProgress(
      stream,
      (err, output) => {
        clearTimeout(timer);
        if (err) {
          reject(err);
          return;
        }
        // Check the last event for errorDetail.
        const errEvent = (output || []).find((e: any) => e.errorDetail || e.error);
        if (errEvent) {
          reject(new Error(errEvent.error || errEvent.errorDetail?.message || 'Build failed'));
          return;
        }
        resolve();
      },
      (event: any) => {
        if (event.stream) logs.push(String(event.stream));
        if (event.error) logs.push('ERROR: ' + String(event.error));
      },
    );
  });

  return { tag, logs: logs.join('') };
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  oomKilled: boolean;
  durationMs: number;
}

/**
 * Run a container for a single app action and wait for it to finish.
 * Returns stdout, stderr, exit code, and flags for timeout / OOM.
 */
export async function runAppContainer(opts: {
  appId: string;
  runId: string;
  action: string;
  inputs: Record<string, unknown>;
  secrets: Record<string, string>;
  image?: string;
  timeoutMs?: number;
  memory?: string;
  cpus?: number;
  network?: string;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? RUNNER_TIMEOUT;
  const memoryBytes = parseMemory(opts.memory ?? RUNNER_MEMORY);
  const cpus = opts.cpus ?? RUNNER_CPUS;
  const network = opts.network ?? RUNNER_NETWORK;

  const configArg = JSON.stringify({ action: opts.action, inputs: opts.inputs });

  const env = Object.entries(opts.secrets).map(([k, v]) => `${k}=${v}`);

  // Use explicit image if provided. Otherwise look up the app's current docker_image
  // from the DB (version-aware). Fall back to the legacy :latest tag for compat.
  let imageName = opts.image;
  if (!imageName) {
    const appRow = db.prepare('SELECT docker_image FROM apps WHERE id = ?').get(opts.appId) as { docker_image: string | null } | undefined;
    imageName = appRow?.docker_image || imageTag(opts.appId);
  }

  const container = await docker.createContainer({
    Image: imageName,
    name: `floom-run-${opts.runId}`,
    Cmd: [configArg],
    Env: env,
    HostConfig: {
      AutoRemove: false,
      Memory: memoryBytes,
      MemorySwap: memoryBytes,
      NanoCpus: Math.floor(cpus * 1e9),
      NetworkMode: network,
      // Never give apps access to the docker socket or host filesystem.
      Binds: [],
      ReadonlyRootfs: false,
    },
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
  });

  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  stdoutStream.on('data', (c) => {
    const buf = Buffer.from(c);
    stdoutChunks.push(buf);
    if (opts.onOutput) opts.onOutput(buf.toString('utf8'), 'stdout');
  });
  stderrStream.on('data', (c) => {
    const buf = Buffer.from(c);
    stderrChunks.push(buf);
    if (opts.onOutput) opts.onOutput(buf.toString('utf8'), 'stderr');
  });

  const attachStream = await container.attach({
    stream: true,
    stdout: true,
    stderr: true,
  });
  container.modem.demuxStream(attachStream, stdoutStream, stderrStream);

  const startedAt = Date.now();
  let timedOut = false;

  await container.start();

  // Race the container wait against our timeout.
  const waitPromise = container.wait();
  const timeoutPromise = new Promise<'timeout'>((resolve) =>
    setTimeout(() => resolve('timeout'), timeoutMs),
  );

  const result = await Promise.race([waitPromise, timeoutPromise]);

  if (result === 'timeout') {
    timedOut = true;
    try {
      await container.kill();
    } catch {
      // container may already be gone
    }
  }

  // Wait for the stream to drain.
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Inspect for final state (exit code, OOMKilled).
  let exitCode = -1;
  let oomKilled = false;
  try {
    const info = await container.inspect();
    exitCode = info.State.ExitCode ?? -1;
    oomKilled = Boolean(info.State.OOMKilled);
  } catch {
    // inspect can fail if the container vanished
  }

  // Clean up.
  try {
    await container.remove({ force: true });
  } catch {
    // best-effort
  }

  return {
    exitCode,
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
    timedOut,
    oomKilled,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Remove the Docker image for an app. Silently ignores missing images.
 */
export async function removeAppImage(appId: string): Promise<void> {
  const tag = imageTag(appId);
  try {
    const image = docker.getImage(tag);
    await image.remove({ force: true });
  } catch {
    // image may not exist
  }
}

/**
 * Remove multiple Docker images by tag. Used when deleting an app that has
 * versioned images. Silently ignores missing images.
 */
export async function removeAppImages(tags: string[]): Promise<void> {
  for (const tag of tags) {
    try {
      const image = docker.getImage(tag);
      await image.remove({ force: true });
    } catch {
      // image may not exist
    }
  }
}
