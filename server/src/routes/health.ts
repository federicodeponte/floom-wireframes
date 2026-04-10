import { Hono } from 'hono';
import { execSync } from 'node:child_process';
import Dockerode from 'dockerode';
import { db } from '../db.js';

export const healthRouter = new Hono();

healthRouter.get('/', async (c) => {
  const checks = {
    sqlite: false,
    docker: false,
    disk_ok: false,
  };

  // SQLite
  try {
    db.prepare('SELECT 1').get();
    checks.sqlite = true;
  } catch {}

  // Docker daemon
  try {
    const docker = new Dockerode();
    await docker.ping();
    checks.docker = true;
  } catch {}

  // Disk (data dir > 1GB free)
  try {
    const stats = execSync('df --output=avail /data 2>/dev/null | tail -1').toString().trim();
    checks.disk_ok = parseInt(stats) > 1048576; // 1GB in KB
  } catch {
    // If /data doesn't exist (local dev), check current dir
    try {
      const stats = execSync('df --output=avail . 2>/dev/null | tail -1').toString().trim();
      checks.disk_ok = parseInt(stats) > 1048576;
    } catch {}
  }

  const allOk = Object.values(checks).every(Boolean);
  return c.json(
    {
      ok: allOk,
      checks,
      service: 'floom-docker',
      version: '1.0.0',
      time: new Date().toISOString(),
    },
    allOk ? 200 : 503,
  );
});
