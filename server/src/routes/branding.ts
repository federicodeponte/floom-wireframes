import { Hono } from 'hono';
import { db } from '../db.js';
import type { BrandingSettings } from '../types.js';

export const brandingRouter = new Hono();

/**
 * Read current branding settings. Env vars take priority over DB values.
 * This is public — the login page needs it before authentication.
 */
export function getBrandingSettings(): BrandingSettings {
  const rows = db.prepare('SELECT key, value FROM branding').all() as Array<{ key: string; value: string }>;
  const dbValues: Record<string, string> = {};
  for (const row of rows) dbValues[row.key] = row.value;

  return {
    product_name: process.env.BRAND_NAME || dbValues.product_name || 'Floom Docker',
    logo_text: process.env.BRAND_LOGO_TEXT || dbValues.logo_text || 'Floom Docker',
    logo_svg: process.env.BRAND_LOGO || dbValues.logo_svg || '',
    primary_color: process.env.BRAND_PRIMARY || dbValues.primary_color || '#059669',
    background_color: process.env.BRAND_BG || dbValues.background_color || '#fafaf7',
  };
}

// GET /api/branding -- public, no auth required
brandingRouter.get('/', (c) => {
  return c.json(getBrandingSettings());
});

// PATCH /api/branding -- admin update (auth required, handled by middleware)
brandingRouter.patch('/', async (c) => {
  let body: Partial<BrandingSettings>;
  try {
    body = (await c.req.json()) as Partial<BrandingSettings>;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const validKeys = ['product_name', 'logo_text', 'logo_svg', 'primary_color', 'background_color'] as const;
  const upsert = db.prepare(
    `INSERT INTO branding (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  );

  for (const key of validKeys) {
    const value = body[key];
    if (typeof value === 'string') {
      upsert.run(key, value);
    }
  }

  return c.json(getBrandingSettings());
});
