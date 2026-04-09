import { db } from '../db.js';
import type { OAuthConnectionRecord, OAuthProviderRecord } from '../types.js';

const REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const EXPIRY_BUFFER_MS = 10 * 60 * 1000; // refresh if expires within 10 minutes

/**
 * Start a background interval that refreshes OAuth tokens nearing expiry.
 * Best-effort: logs errors but never crashes the server.
 */
export function startTokenRefresher(): void {
  // Run once immediately, then on interval.
  void refreshExpiring();
  setInterval(() => {
    void refreshExpiring();
  }, REFRESH_INTERVAL_MS);
  console.log('[oauth] Token refresher started (every 5m)');
}

async function refreshExpiring(): Promise<void> {
  const threshold = new Date(Date.now() + EXPIRY_BUFFER_MS).toISOString();

  const expiring = db
    .prepare(
      `SELECT c.*, p.token_url, p.client_id, p.client_secret, p.slug AS provider_slug
       FROM oauth_connections c
       JOIN oauth_providers p ON p.id = c.provider_id
       WHERE c.expires_at IS NOT NULL
         AND c.expires_at < ?
         AND c.refresh_token IS NOT NULL`,
    )
    .all(threshold) as (OAuthConnectionRecord & {
    token_url: string;
    client_id: string | null;
    client_secret: string | null;
    provider_slug: string;
  })[];

  for (const conn of expiring) {
    if (!conn.client_id || !conn.client_secret || !conn.refresh_token) continue;
    try {
      await refreshToken(conn);
    } catch (err) {
      console.error(
        `[oauth] Failed to refresh token for connection ${conn.id} (${conn.provider_slug}):`,
        err,
      );
    }
  }
}

async function refreshToken(
  conn: OAuthConnectionRecord & {
    token_url: string;
    client_id: string | null;
    client_secret: string | null;
    provider_slug: string;
  },
): Promise<void> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: conn.refresh_token!,
    client_id: conn.client_id!,
    client_secret: conn.client_secret!,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  // GitHub returns JSON only if we ask for it.
  if (conn.provider_slug === 'github') {
    headers['Accept'] = 'application/json';
  }

  const res = await fetch(conn.token_url, {
    method: 'POST',
    headers,
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    // If the refresh token is revoked/expired, mark the connection as expired
    // but do not delete it so the user sees it needs re-authentication.
    if (res.status === 400 || res.status === 401) {
      db.prepare(
        "UPDATE oauth_connections SET expires_at = datetime('now', '-1 hour') WHERE id = ?",
      ).run(conn.id);
      console.warn(
        `[oauth] Refresh token revoked for ${conn.provider_slug} connection ${conn.id}. Marked as expired.`,
      );
      return;
    }
    throw new Error(`Token refresh failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!data.access_token) {
    throw new Error('No access_token in refresh response');
  }

  const newExpiresAt = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : null;

  const sets: string[] = ['access_token = ?'];
  const params: unknown[] = [data.access_token];

  // Some providers rotate refresh tokens.
  if (data.refresh_token) {
    sets.push('refresh_token = ?');
    params.push(data.refresh_token);
  }

  if (newExpiresAt) {
    sets.push('expires_at = ?');
    params.push(newExpiresAt);
  }

  params.push(conn.id);
  db.prepare(
    `UPDATE oauth_connections SET ${sets.join(', ')} WHERE id = ?`,
  ).run(...params);

  console.log(
    `[oauth] Refreshed token for ${conn.provider_slug} connection ${conn.id}`,
  );
}
