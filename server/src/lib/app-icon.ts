/**
 * Generate a deterministic icon URL for an app based on its name.
 * Produces an inline SVG data URI with the app's initials on a colored background.
 */
export function generateAppIconUrl(name: string): string {
  const words = name.trim().split(/\s+/);
  const initials = words.length >= 2
    ? (words[0][0] + words[1][0]).toUpperCase()
    : name.slice(0, 2).toUpperCase();
  const colors = [
    '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e',
    '#f97316', '#eab308', '#22c55e', '#14b8a6',
    '#06b6d4', '#3b82f6', '#7c3aed', '#a855f7',
  ];
  let hash = 0;
  for (const ch of name) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
  const color = colors[Math.abs(hash) % colors.length];
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="${color}"/><text x="24" y="30" text-anchor="middle" fill="white" font-family="system-ui" font-weight="600" font-size="18">${initials}</text></svg>`
  )}`;
}
