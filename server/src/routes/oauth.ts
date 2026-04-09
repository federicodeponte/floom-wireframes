import { Hono } from 'hono';
import { randomBytes } from 'node:crypto';
import { db } from '../db.js';
import { newOAuthConnectionId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { OAuthProviderRecord, OAuthConnectionRecord } from '../types.js';

export const oauthRouter = new Hono();

const STATE_COOKIE_NAME = 'floom_oauth_state';

function getPublicUrl(): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const port = process.env.PORT || '3000';
  return `http://localhost:${port}`;
}

// ---------------------------------------------------------------------------
// Admin: list providers (hide client_secret, show configured status)
// ---------------------------------------------------------------------------
oauthRouter.get('/providers', (c) => {
  const rows = db
    .prepare('SELECT * FROM oauth_providers ORDER BY name ASC')
    .all() as OAuthProviderRecord[];

  return c.json(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      icon: r.icon,
      configured: r.client_id !== null && r.client_id !== '',
      scopes: r.scopes,
      auth_url: r.auth_url,
      token_url: r.token_url,
      created_at: r.created_at,
    })),
  );
});

// ---------------------------------------------------------------------------
// Admin: configure provider client_id + client_secret
// ---------------------------------------------------------------------------
oauthRouter.patch('/providers/:id', async (c) => {
  const id = c.req.param('id');
  const row = db
    .prepare('SELECT id FROM oauth_providers WHERE id = ?')
    .get(id) as OAuthProviderRecord | undefined;
  if (!row) return c.json({ error: 'Provider not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    client_id?: string;
    client_secret?: string;
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.client_id !== undefined) {
    sets.push('client_id = ?');
    params.push(body.client_id || null);
  }
  if (body.client_secret !== undefined) {
    sets.push('client_secret = ?');
    params.push(body.client_secret || null);
  }

  if (sets.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  params.push(id);
  db.prepare(`UPDATE oauth_providers SET ${sets.join(', ')} WHERE id = ?`).run(
    ...params,
  );

  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// User: initiate OAuth flow
// ---------------------------------------------------------------------------
oauthRouter.get('/:slug/connect', (c) => {
  const slug = c.req.param('slug');
  const provider = db
    .prepare('SELECT * FROM oauth_providers WHERE slug = ?')
    .get(slug) as OAuthProviderRecord | undefined;
  if (!provider) return c.json({ error: 'Unknown provider' }, 404);

  if (!provider.client_id) {
    return c.json(
      { error: `Provider "${provider.name}" is not configured. Set client_id first.` },
      400,
    );
  }

  const state = randomBytes(24).toString('hex');
  const redirectUri = `${getPublicUrl()}/api/oauth/callback`;

  const params = new URLSearchParams({
    client_id: provider.client_id,
    redirect_uri: redirectUri,
    scope: provider.scopes,
    state,
    response_type: 'code',
  });

  // Notion uses a slightly different param name but still accepts scope.
  // Google needs access_type=offline to get a refresh token.
  if (provider.slug === 'google') {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  }

  const authorizeUrl = `${provider.auth_url}?${params.toString()}`;

  // Store state + provider slug in a short-lived cookie.
  const stateCookie = [
    `${STATE_COOKIE_NAME}=${state}:${provider.slug}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=600', // 10 minutes
  ].join('; ');

  c.header('Set-Cookie', stateCookie);

  return c.json({ redirect_url: authorizeUrl });
});

// ---------------------------------------------------------------------------
// OAuth callback -- exchange code for tokens, store connection
// ---------------------------------------------------------------------------
oauthRouter.get('/callback', async (c) => {
  const code = c.req.query('code');
  const stateParam = c.req.query('state');
  const errorParam = c.req.query('error');

  if (errorParam) {
    return c.redirect(`/#/connections?error=${encodeURIComponent(errorParam)}`);
  }

  if (!code || !stateParam) {
    return c.redirect('/#/connections?error=missing_code_or_state');
  }

  // Verify state from cookie.
  const cookieHeader = c.req.header('cookie') || '';
  let stateCookieValue: string | undefined;
  for (const raw of cookieHeader.split(';')) {
    const eq = raw.indexOf('=');
    if (eq === -1) continue;
    const name = raw.slice(0, eq).trim();
    if (name === STATE_COOKIE_NAME) {
      stateCookieValue = raw.slice(eq + 1).trim();
    }
  }

  if (!stateCookieValue) {
    return c.redirect('/#/connections?error=missing_state_cookie');
  }

  const [expectedState, providerSlug] = stateCookieValue.split(':');
  if (stateParam !== expectedState) {
    return c.redirect('/#/connections?error=state_mismatch');
  }

  const provider = db
    .prepare('SELECT * FROM oauth_providers WHERE slug = ?')
    .get(providerSlug) as OAuthProviderRecord | undefined;

  if (!provider || !provider.client_id || !provider.client_secret) {
    return c.redirect('/#/connections?error=provider_not_configured');
  }

  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const redirectUri = `${getPublicUrl()}/api/oauth/callback`;

  // Exchange authorization code for tokens.
  try {
    const tokenBody: Record<string, string> = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: provider.client_id,
      client_secret: provider.client_secret,
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };

    // GitHub returns JSON only if we ask for it.
    if (provider.slug === 'github') {
      headers['Accept'] = 'application/json';
    }

    // Notion uses Basic auth for token exchange.
    if (provider.slug === 'notion') {
      const credentials = Buffer.from(
        `${provider.client_id}:${provider.client_secret}`,
      ).toString('base64');
      headers['Authorization'] = `Basic ${credentials}`;
      headers['Content-Type'] = 'application/json';
    }

    let tokenRes: Response;
    if (provider.slug === 'notion') {
      tokenRes = await fetch(provider.token_url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
    } else {
      tokenRes = await fetch(provider.token_url, {
        method: 'POST',
        headers,
        body: new URLSearchParams(tokenBody).toString(),
      });
    }

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      console.error(`[oauth] Token exchange failed for ${provider.slug}:`, text);
      return c.redirect(
        `/#/connections?error=${encodeURIComponent(`token_exchange_failed: ${tokenRes.status}`)}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      // Slack nests the token
      authed_user?: { access_token?: string; scope?: string };
      // Notion
      owner?: { user?: { name?: string } };
      workspace_name?: string;
    };

    // Slack returns the user token under authed_user for user-token flows.
    const accessToken =
      tokenData.access_token ||
      tokenData.authed_user?.access_token;

    if (!accessToken) {
      console.error('[oauth] No access_token in response:', tokenData);
      return c.redirect('/#/connections?error=no_access_token');
    }

    const refreshToken = tokenData.refresh_token || null;
    const tokenScopes =
      tokenData.scope ||
      tokenData.authed_user?.scope ||
      null;

    let expiresAt: string | null = null;
    if (tokenData.expires_in && typeof tokenData.expires_in === 'number') {
      expiresAt = new Date(
        Date.now() + tokenData.expires_in * 1000,
      ).toISOString();
    }

    // Try to get account label (best-effort).
    let accountLabel: string | null = null;
    try {
      accountLabel = await fetchAccountLabel(provider.slug, accessToken, tokenData);
    } catch (err) {
      console.warn('[oauth] Failed to fetch account label:', err);
    }

    // Store the connection.
    const connId = newOAuthConnectionId();
    db.prepare(
      `INSERT INTO oauth_connections
       (id, workspace_id, provider_id, access_token, refresh_token, expires_at, token_scopes, account_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      connId,
      workspaceId,
      provider.id,
      accessToken,
      refreshToken,
      expiresAt,
      tokenScopes,
      accountLabel,
    );

    // Clear the state cookie.
    c.header(
      'Set-Cookie',
      `${STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    );

    return c.redirect(`/#/connections?connected=${provider.slug}`);
  } catch (err) {
    console.error('[oauth] Callback error:', err);
    return c.redirect('/#/connections?error=callback_exception');
  }
});

// ---------------------------------------------------------------------------
// User: list connections for current workspace
// ---------------------------------------------------------------------------
oauthRouter.get('/connections', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const rows = db
    .prepare(
      `SELECT c.*, p.slug AS provider_slug, p.name AS provider_name, p.icon AS provider_icon
       FROM oauth_connections c
       JOIN oauth_providers p ON p.id = c.provider_id
       WHERE c.workspace_id = ?
       ORDER BY c.created_at DESC`,
    )
    .all(workspaceId) as (OAuthConnectionRecord & {
    provider_slug: string;
    provider_name: string;
    provider_icon: string | null;
  })[];

  return c.json(
    rows.map((r) => ({
      id: r.id,
      provider_slug: r.provider_slug,
      provider_name: r.provider_name,
      provider_icon: r.provider_icon,
      account_label: r.account_label,
      expires_at: r.expires_at,
      token_scopes: r.token_scopes,
      created_at: r.created_at,
    })),
  );
});

// ---------------------------------------------------------------------------
// User: delete connection
// ---------------------------------------------------------------------------
oauthRouter.delete('/connections/:id', (c) => {
  const id = c.req.param('id');
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const { changes } = db
    .prepare('DELETE FROM oauth_connections WHERE id = ? AND workspace_id = ?')
    .run(id, workspaceId);

  if (changes === 0) return c.json({ error: 'Connection not found' }, 404);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Helper: fetch the user's email/username for the account label
// ---------------------------------------------------------------------------
async function fetchAccountLabel(
  slug: string,
  accessToken: string,
  tokenData: Record<string, unknown>,
): Promise<string | null> {
  switch (slug) {
    case 'google': {
      const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { email?: string };
      return data.email || null;
    }
    case 'github': {
      const res = await fetch('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/vnd.github+json',
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { login?: string; email?: string };
      return data.email || data.login || null;
    }
    case 'slack': {
      // Slack: use auth.test to get the team + user info.
      const res = await fetch('https://slack.com/api/auth.test', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { user?: string; team?: string };
      return data.user ? `${data.user}@${data.team || 'slack'}` : null;
    }
    case 'microsoft': {
      const res = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        mail?: string;
        userPrincipalName?: string;
      };
      return data.mail || data.userPrincipalName || null;
    }
    case 'notion': {
      // Notion returns owner info in the token response itself.
      const owner = tokenData.owner as
        | { user?: { name?: string } }
        | undefined;
      const wsName = tokenData.workspace_name as string | undefined;
      return owner?.user?.name || wsName || null;
    }
    default:
      return null;
  }
}
