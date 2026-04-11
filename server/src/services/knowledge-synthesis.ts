import { db } from '../db.js';
import type { DocumentRecord } from '../types.js';

/**
 * Cross-document knowledge synthesis.
 *
 * Takes every document uploaded to a workspace, sends them to Gemini in a
 * single batched prompt, and asks for structured facts grouped into
 * categories the user cares about (Team, Tools, Processes, Preferences,
 * Projects, History). The output is the "What I know about your company"
 * panel on the Documents page -- the proof that the agent actually read
 * what the user uploaded.
 *
 * Cached per workspace in the `knowledge_synthesis` table. Invalidated
 * whenever a document is uploaded or deleted.
 */

export const KNOWLEDGE_CATEGORIES = [
  'Team',
  'Tools',
  'Processes',
  'Preferences',
  'Projects',
  'History',
] as const;

export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

export type KnowledgeFactConfidence = 'verified' | 'inferred';

export interface KnowledgeFact {
  text: string;
  source_doc_id: string;
  source_doc_name: string;
  confidence: KnowledgeFactConfidence;
}

export interface KnowledgeSynthesis {
  generated_at: string;       // ISO timestamp
  document_count: number;
  categories: Record<KnowledgeCategory, KnowledgeFact[]>;
  // Present when the LLM call failed but we still want to surface a
  // useful state to the UI (empty categories + error message).
  error?: string;
}

// Gemini REST config. We use fetch directly to avoid pulling in a client
// dependency -- the codebase deliberately ships with a small dep tree.
const GEMINI_MODEL = 'gemini-3.1-pro-preview';
const GEMINI_ENDPOINT = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

// Hard cap on how much text we hand to the LLM in a single request. Each
// document gets trimmed to its first N characters before being concatenated.
// This keeps prompt size predictable even when the user uploads 20 PDFs.
const PER_DOC_CHAR_LIMIT = 8_000;
const TOTAL_CHAR_LIMIT = 120_000;

/**
 * Build an empty-but-valid synthesis skeleton. Used for zero-doc workspaces
 * and as the fallback shape when the LLM fails so the UI doesn't crash.
 */
function emptySynthesis(documentCount: number, error?: string): KnowledgeSynthesis {
  const categories = {} as Record<KnowledgeCategory, KnowledgeFact[]>;
  for (const cat of KNOWLEDGE_CATEGORIES) categories[cat] = [];
  return {
    generated_at: new Date().toISOString(),
    document_count: documentCount,
    categories,
    ...(error ? { error } : {}),
  };
}

/**
 * Fetch all documents for a workspace. Returns raw text so we can stream it
 * straight to the LLM. Skips any doc with no extractable text.
 */
function loadWorkspaceDocuments(workspaceId: string): DocumentRecord[] {
  return db
    .prepare(
      'SELECT id, name, content_type, raw_text, file_size, folder_id, summary, created_at, workspace_id FROM documents WHERE workspace_id = ? ORDER BY created_at ASC',
    )
    .all(workspaceId)
    .filter((row): row is DocumentRecord => {
      const r = row as DocumentRecord;
      return !!r.raw_text && r.raw_text.trim().length > 0;
    });
}

/**
 * Build the prompt. We ask for strict JSON with a fixed schema; the
 * `source_doc_id` comes from the numeric tags we prepend to each document.
 */
function buildPrompt(docs: DocumentRecord[]): string {
  const categoryList = KNOWLEDGE_CATEGORIES.join(', ');

  let totalChars = 0;
  const parts: string[] = [];
  for (const doc of docs) {
    if (totalChars >= TOTAL_CHAR_LIMIT) {
      parts.push(`[... ${docs.length - parts.length} more documents omitted for prompt size ...]`);
      break;
    }
    const slice = doc.raw_text.slice(0, PER_DOC_CHAR_LIMIT);
    totalChars += slice.length;
    parts.push(
      [
        `--- DOCUMENT ---`,
        `doc_id: ${doc.id}`,
        `name: ${doc.name}`,
        `content:`,
        slice,
        `--- END DOCUMENT ---`,
      ].join('\n'),
    );
  }
  const documentsBlock = parts.join('\n\n');

  return [
    `You are reading a user's private knowledge base. The user has uploaded the documents below so their AI assistant can understand their company, projects, and working style.`,
    ``,
    `Your job: extract concrete facts from these documents and group them into the following six categories: ${categoryList}.`,
    ``,
    `Rules:`,
    `- Every fact must be grounded in one specific document. Use that document's doc_id as source_doc_id.`,
    `- Prefer short, concrete facts ("Jannik is the Tuyo/SignalDash partner") over vague summaries ("there are partnerships").`,
    `- Mark confidence as "verified" when the fact is stated explicitly in the document. Mark it "inferred" when you had to read between the lines.`,
    `- Aim for 3-8 facts per category when the documents support it. Skip a category entirely (empty array) if the documents say nothing about it.`,
    `- Do NOT invent facts that aren't in the documents. If the docs don't mention team members, the Team array is empty.`,
    `- Keep each fact under 180 characters.`,
    ``,
    `Category definitions:`,
    `- Team: people, roles, who does what, reporting lines, collaborators`,
    `- Tools: software, services, SaaS, APIs, libraries, internal tools the user works with`,
    `- Processes: how work gets done, workflows, rituals, deployment flows, decision processes`,
    `- Preferences: taste, writing style, design choices, strong opinions, "never do X", "always do Y"`,
    `- Projects: ongoing or past projects, products, codebases, initiatives`,
    `- History: events, incidents, milestones, past exits, things that happened`,
    ``,
    `Return ONLY valid JSON matching this exact schema, with no prose, no markdown fences:`,
    `{`,
    `  "categories": {`,
    `    "Team": [{"text": "...", "source_doc_id": "doc_xxx", "confidence": "verified"}],`,
    `    "Tools": [...],`,
    `    "Processes": [...],`,
    `    "Preferences": [...],`,
    `    "Projects": [...],`,
    `    "History": [...]`,
    `  }`,
    `}`,
    ``,
    `DOCUMENTS:`,
    ``,
    documentsBlock,
  ].join('\n');
}

/**
 * Call Gemini's REST API. Returns the raw text reply (which should be JSON).
 */
async function callGemini(prompt: string, apiKey: string): Promise<string> {
  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
    },
  };
  const res = await fetch(`${GEMINI_ENDPOINT(GEMINI_MODEL)}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Gemini HTTP ${res.status}: ${detail.slice(0, 500)}`);
  }
  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini returned no text');
  }
  return text;
}

/**
 * Parse the LLM reply into a normalized synthesis. Defends against missing
 * categories, stray fences, and malformed facts. Any fact whose
 * source_doc_id doesn't match a real document is dropped.
 */
function parseSynthesis(
  raw: string,
  docs: DocumentRecord[],
): Record<KnowledgeCategory, KnowledgeFact[]> {
  // Strip accidental markdown fences.
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`Failed to parse Gemini JSON: ${(err as Error).message}`);
  }

  const docById = new Map<string, DocumentRecord>();
  for (const d of docs) docById.set(d.id, d);

  const categories = {} as Record<KnowledgeCategory, KnowledgeFact[]>;
  const input = (parsed as { categories?: Record<string, unknown> })?.categories ?? {};

  for (const cat of KNOWLEDGE_CATEGORIES) {
    const rawFacts = input[cat];
    if (!Array.isArray(rawFacts)) {
      categories[cat] = [];
      continue;
    }
    const facts: KnowledgeFact[] = [];
    for (const f of rawFacts) {
      if (!f || typeof f !== 'object') continue;
      const obj = f as Record<string, unknown>;
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      const sourceId = typeof obj.source_doc_id === 'string' ? obj.source_doc_id.trim() : '';
      const confidenceRaw = typeof obj.confidence === 'string' ? obj.confidence : 'inferred';
      const confidence: KnowledgeFactConfidence =
        confidenceRaw === 'verified' ? 'verified' : 'inferred';
      if (!text || !sourceId) continue;
      const doc = docById.get(sourceId);
      if (!doc) continue; // reject hallucinated doc refs
      facts.push({
        text: text.length > 300 ? text.slice(0, 297) + '...' : text,
        source_doc_id: doc.id,
        source_doc_name: doc.name,
        confidence,
      });
    }
    categories[cat] = facts;
  }
  return categories;
}

/**
 * Public entry point. Run the LLM extraction, cache the result, return it.
 *
 * - Zero-document workspace: returns an empty synthesis, does NOT call the LLM.
 * - No GEMINI_API_KEY configured: returns empty synthesis with an error message.
 * - LLM failure: returns empty synthesis with the error message, still caches
 *   (so the UI shows the error instead of retrying on every page load).
 */
export async function synthesizeKnowledge(
  workspaceId: string,
): Promise<KnowledgeSynthesis> {
  const docs = loadWorkspaceDocuments(workspaceId);
  if (docs.length === 0) {
    const empty = emptySynthesis(0);
    saveSynthesis(workspaceId, empty);
    return empty;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const empty = emptySynthesis(docs.length, 'GEMINI_API_KEY not configured on the server.');
    saveSynthesis(workspaceId, empty);
    return empty;
  }

  const prompt = buildPrompt(docs);
  try {
    const reply = await callGemini(prompt, apiKey);
    const categories = parseSynthesis(reply, docs);
    const result: KnowledgeSynthesis = {
      generated_at: new Date().toISOString(),
      document_count: docs.length,
      categories,
    };
    saveSynthesis(workspaceId, result);
    return result;
  } catch (err) {
    const msg = (err as Error).message || 'Knowledge synthesis failed';
    console.error(`[knowledge-synthesis] ${workspaceId}: ${msg}`);
    const empty = emptySynthesis(docs.length, msg);
    saveSynthesis(workspaceId, empty);
    return empty;
  }
}

/**
 * Load the cached synthesis for a workspace, or null if nothing cached yet.
 */
export function getCachedSynthesis(workspaceId: string): KnowledgeSynthesis | null {
  const row = db
    .prepare('SELECT data FROM knowledge_synthesis WHERE workspace_id = ?')
    .get(workspaceId) as { data: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.data) as KnowledgeSynthesis;
  } catch {
    return null;
  }
}

function saveSynthesis(workspaceId: string, data: KnowledgeSynthesis): void {
  db.prepare(
    `INSERT INTO knowledge_synthesis (workspace_id, data, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(workspace_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
  ).run(workspaceId, JSON.stringify(data), Date.now());
}

/**
 * Drop the cached synthesis for a workspace. Called from the documents
 * route on upload/delete so the next GET refreshes.
 */
export function invalidateSynthesis(workspaceId: string): void {
  db.prepare('DELETE FROM knowledge_synthesis WHERE workspace_id = ?').run(workspaceId);
}
