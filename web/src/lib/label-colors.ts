// Label suggestions and styling. All labels use the same neutral color
// for a clean, consistent look.

export const SUGGESTED_LABELS = [
  "data",
  "scraping",
  "reporting",
  "email",
  "api",
  "scheduling",
  "pdf",
  "ai",
] as const;

export type SuggestedLabel = (typeof SUGGESTED_LABELS)[number];

const NEUTRAL = {
  bg: "bg-secondary",
  text: "text-secondary-foreground",
};

export const LABEL_COLORS: Record<string, { bg: string; text: string }> = {
  _default: NEUTRAL,
};

export function getLabelColor(_label: string) {
  return NEUTRAL;
}
