import { db, DEFAULT_WORKSPACE_ID } from '../db.js';

export const WORKSPACE_COOKIE_NAME = 'floom_workspace';

/**
 * Build a Set-Cookie header for the workspace cookie.
 * HttpOnly + SameSite=Strict to match the session cookie.
 */
export function buildWorkspaceCookie(workspaceId: string): string {
  const parts = [
    `${WORKSPACE_COOKIE_NAME}=${workspaceId}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=31536000', // 1 year
  ];
  return parts.join('; ');
}

/**
 * Extract the workspace cookie value from a raw Cookie header.
 */
export function readWorkspaceCookie(cookieHeader: string | null | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const raw of cookieHeader.split(';')) {
    const eq = raw.indexOf('=');
    if (eq === -1) continue;
    const name = raw.slice(0, eq).trim();
    if (name === WORKSPACE_COOKIE_NAME) {
      return raw.slice(eq + 1).trim();
    }
  }
  return undefined;
}

/**
 * Resolve the effective workspace ID from a cookie header.
 * Falls back to the default workspace if cookie is missing or points to a
 * deleted workspace.
 */
export function resolveWorkspaceId(cookieHeader: string | null | undefined): string {
  const raw = readWorkspaceCookie(cookieHeader);
  if (!raw) return DEFAULT_WORKSPACE_ID;
  const ws = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(raw) as { id: string } | undefined;
  return ws ? raw : DEFAULT_WORKSPACE_ID;
}
