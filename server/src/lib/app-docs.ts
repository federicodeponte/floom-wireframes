import type { ActionSpec, AppRecord, NormalizedManifest } from '../types.js';

function getBaseUrl(): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const port = process.env.PORT || '3000';
  return `http://localhost:${port}`;
}

/**
 * Build auto-generated API documentation for an app. Used by both the
 * authenticated /api/apps/:id/docs and the public /api/public/:slug/docs
 * endpoints. `isPublic` controls whether the public run endpoint is
 * referenced (and auth guidance adjusts accordingly).
 */
export function buildAppDocs(
  row: AppRecord,
  opts?: { isPublic?: boolean },
): Record<string, unknown> {
  const manifest = JSON.parse(row.manifest) as NormalizedManifest;
  const baseUrl = getBaseUrl();
  const isPublic = opts?.isPublic ?? false;

  const webhookEnabled = row.webhook_enabled === 1;
  const webhookPrefix = row.webhook_token_prefix ?? '';

  const actions: Record<string, unknown> = {};

  for (const [actionName, actionSpec] of Object.entries(manifest.actions)) {
    const inputPlaceholders: Record<string, string> = {};
    for (const inp of actionSpec.inputs) {
      if (inp.type === 'url') {
        inputPlaceholders[inp.name] = `<${inp.label || inp.name}>`;
      } else if (inp.type === 'number') {
        inputPlaceholders[inp.name] = '0';
      } else if (inp.type === 'boolean') {
        inputPlaceholders[inp.name] = 'true';
      } else {
        inputPlaceholders[inp.name] = `<${inp.label || inp.name}>`;
      }
    }

    const bodyObj = { action: actionName, inputs: inputPlaceholders };
    const bodyJson = JSON.stringify(bodyObj, null, 2);

    // REST API section
    const restUrl = isPublic && row.published_slug
      ? `${baseUrl}/api/public/${row.published_slug}/run`
      : `${baseUrl}/api/apps/${row.id}/run`;

    const curlAuth = isPublic
      ? ''
      : ' \\\n  -H "Cookie: session=<your-session>"';

    const restCurl = `curl -X POST ${restUrl}${curlAuth} \\
  -H "Content-Type: application/json" \\
  -d '${bodyJson}'`;

    // Webhook section
    let webhook: unknown = null;
    if (webhookEnabled) {
      const tokenHint = webhookPrefix ? `${webhookPrefix}...` : '<your-webhook-token>';
      const webhookUrl = `${baseUrl}/api/hooks/${row.id}/${tokenHint}`;
      const webhookCurl = `curl -X POST ${webhookUrl} \\
  -H "Content-Type: application/json" \\
  -d '${bodyJson}'`;

      webhook = {
        url: webhookUrl,
        curl: webhookCurl,
      };
    }

    // MCP section
    const mcp = {
      tool_name: 'floom_run',
      params: {
        appId: row.id,
        action: actionName,
        inputs: inputPlaceholders,
      },
    };

    actions[actionName] = {
      label: actionSpec.label,
      description: actionSpec.description || null,
      rest_api: {
        method: 'POST',
        url: restUrl,
        headers: { 'Content-Type': 'application/json' },
        body: bodyObj,
        curl: restCurl,
      },
      webhook,
      mcp,
      inputs: actionSpec.inputs,
      outputs: actionSpec.outputs,
    };
  }

  // Webhook top-level section
  const webhookSection: Record<string, unknown> = {
    enabled: webhookEnabled,
  };
  if (webhookEnabled) {
    const tokenHint = webhookPrefix ? `${webhookPrefix}...` : '<your-webhook-token>';
    webhookSection.trigger_url = `${baseUrl}/api/hooks/${row.id}/${tokenHint}`;
    webhookSection.curl = `curl -X POST ${webhookSection.trigger_url} \\
  -H "Content-Type: application/json" \\
  -d '{"action": "<action>", "inputs": {...}}'`;
  }

  // MCP config section
  const mcpConfig = {
    claude_desktop: {
      mcpServers: { floom: { url: `${baseUrl}/mcp` } },
    },
    claude_code: {
      mcpServers: { floom: { url: `${baseUrl}/mcp` } },
    },
  };

  // Auth section
  const auth: Record<string, string> = {};
  if (isPublic) {
    auth.public = 'This app is publicly accessible. No auth needed for the public run endpoint.';
  } else {
    auth.session = 'Cookie-based. Login via POST /api/auth/login.';
  }
  if (webhookEnabled) {
    auth.webhook = 'Token-based. Enable webhook in app settings to get a trigger URL.';
  }

  return {
    name: manifest.name,
    description: manifest.description,
    base_url: baseUrl,
    app_id: row.id,
    published_slug: row.published_slug || null,
    actions,
    webhook: webhookSection,
    mcp_config: mcpConfig,
    auth,
  };
}
