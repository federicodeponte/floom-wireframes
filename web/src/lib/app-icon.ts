/**
 * Generate a deterministic app icon as an inline SVG data URI.
 * Same name always produces the same icon (initials + background color).
 */
export function generateAppIcon(name: string, customUrl?: string | null): string {
  if (customUrl) return customUrl;
  const words = name.trim().split(/\s+/);
  const initials = words.length >= 2
    ? (words[0][0] + words[1][0]).toUpperCase()
    : name.slice(0, 2).toUpperCase();
  const colors = [
    '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e',
    '#f97316', '#eab308', '#22c55e', '#14b8a6',
    '#06b6d4', '#3b82f6', '#7c3aed', '#a855f7',
  ];
  const hash = Array.from(name).reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0);
  const color = colors[Math.abs(hash) % colors.length];
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="${color}"/><text x="24" y="30" text-anchor="middle" fill="white" font-family="system-ui" font-weight="600" font-size="18">${initials}</text></svg>`
  )}`;
}
