import type { InputSpec } from '../types.js';

export interface KnowledgeDoc {
  name: string;
  raw_text: string;
}

// Common English stopwords to skip when extracting keywords from text inputs.
const STOPWORDS = new Set([
  'about', 'also', 'been', 'best', 'come', 'does', 'each', 'even',
  'find', 'from', 'good', 'have', 'here', 'into', 'just', 'know',
  'like', 'long', 'look', 'make', 'many', 'more', 'most', 'much',
  'must', 'need', 'only', 'over', 'some', 'such', 'than', 'that',
  'them', 'then', 'they', 'this', 'time', 'very', 'want', 'well',
  'were', 'what', 'when', 'will', 'with', 'your', 'their', 'there',
  'these', 'those', 'would', 'could', 'should', 'which', 'while',
  'being', 'after', 'before', 'because', 'between', 'under', 'again',
  'other', 'where', 'doing', 'having', 'during', 'through',
]);

/**
 * Extract keywords from run inputs based on their type spec, then match
 * workspace knowledge documents against those keywords. Returns only the
 * relevant documents. Falls back to returning all documents if no keywords
 * are found or nothing matches (backwards-compatible).
 */
export function matchKnowledgeDocs(
  docs: KnowledgeDoc[],
  inputs: Record<string, unknown>,
  inputSpecs: InputSpec[],
): { matched: KnowledgeDoc[]; keywords: Set<string> } {
  const keywords = new Set<string>();

  for (const spec of inputSpecs) {
    const value = inputs[spec.name];
    if (value === null || value === undefined) continue;

    if (spec.type === 'url' && typeof value === 'string') {
      try {
        const raw = value.startsWith('http') ? value : `https://${value}`;
        const url = new URL(raw);
        const domain = url.hostname.replace(/^www\./, '');
        keywords.add(domain.toLowerCase());
        // Also add the domain without TLD: scaile.tech -> scaile
        const parts = domain.split('.');
        if (parts.length >= 2) keywords.add(parts[0].toLowerCase());
      } catch {
        // ignore invalid URLs
      }
    }

    if ((spec.type === 'text' || spec.type === 'textarea') && typeof value === 'string') {
      const words = value
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3 && !STOPWORDS.has(w));
      for (const w of words) keywords.add(w);
    }
    // number, boolean, date, enum, file: skip
  }

  if (keywords.size === 0) {
    return { matched: docs, keywords };
  }

  const kwArray = Array.from(keywords);
  const matched = docs.filter((doc) => {
    const haystack = (doc.name + ' ' + doc.raw_text).toLowerCase();
    return kwArray.some((kw) => haystack.includes(kw));
  });

  // Fallback: if nothing matched, inject all (so existing apps don't break)
  return {
    matched: matched.length > 0 ? matched : docs,
    keywords,
  };
}
