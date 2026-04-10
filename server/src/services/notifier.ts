import { db } from '../db.js';

/**
 * Fire-and-forget webhook delivery. Looks up enabled webhooks for the given
 * workspace + event and POSTs the payload to each URL. Failures are logged
 * but never block the caller.
 */
export function notify(
  workspaceId: string,
  event: string,
  payload: Record<string, unknown>,
): void {
  let webhooks: Array<{ url: string }>;
  try {
    webhooks = db
      .prepare(
        "SELECT url FROM notification_webhooks WHERE workspace_id = ? AND enabled = 1 AND events LIKE ?",
      )
      .all(workspaceId, `%"${event}"%`) as Array<{ url: string }>;
  } catch {
    // Table may not exist yet on first boot before migration runs; silently skip.
    return;
  }

  for (const wh of webhooks) {
    fetch(wh.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event,
        timestamp: new Date().toISOString(),
        ...payload,
      }),
    }).catch((err) => {
      console.warn(`[notify] webhook to ${wh.url} failed: ${(err as Error).message}`);
    });
  }
}
