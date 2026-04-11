import { Hono } from 'hono';
import { db } from '../db.js';
import { newDocumentId } from '../lib/ids.js';
import { resolveWorkspaceId } from '../lib/workspace.js';
import type { DocumentRecord } from '../types.js';
import {
  getCachedSynthesis,
  invalidateSynthesis,
  synthesizeKnowledge,
} from '../services/knowledge-synthesis.js';

// Reuse text extraction helpers from file-parser.ts via dynamic import
// (they aren't exported individually, so we inline lightweight versions here
// that match the same logic).

function stripHtml(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function csvToText(csv: string): string {
  const lines = csv.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return '';
  return lines.join('\n');
}

async function extractPdfText(buf: Buffer): Promise<string> {
  try {
    const pdf = (await import('pdf-parse')).default;
    const data = await pdf(buf);
    return data.text;
  } catch {
    return '[PDF text extraction unavailable]';
  }
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB hard reject
const WARN_FILE_SIZE = 1 * 1024 * 1024; // 1 MB warning (still accepted)

const ALLOWED_TYPES: Record<string, string[]> = {
  'text/plain': ['.txt'],
  'text/markdown': ['.md'],
  'text/html': ['.html', '.htm'],
  'application/pdf': ['.pdf'],
  'text/csv': ['.csv'],
  'application/json': ['.json'],
};

// Also allow by extension for cases where mime type is generic
const EXT_TO_TYPE: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.json': 'application/json',
};

function resolveContentType(mime: string, filename: string): string | null {
  // Check if the mime type is directly allowed
  if (ALLOWED_TYPES[mime]) return mime;

  // Fall back to extension-based detection
  const ext = ('.' + (filename.split('.').pop() || '')).toLowerCase();
  return EXT_TO_TYPE[ext] ?? null;
}

/**
 * Extract key capitalized multi-word phrases from text.
 * Returns up to 5 phrases that appear more than once.
 */
function extractKeyPhrases(rawText: string): string[] {
  const matches = rawText.match(/[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+/g) || [];
  const counts = new Map<string, number>();
  for (const m of matches) {
    const key = m.trim();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  // Return phrases appearing 2+ times, sorted by frequency, top 5
  return Array.from(counts.entries())
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([phrase]) => phrase);
}

/**
 * Generate a structured summary of extracted text content.
 * Heuristic only, no LLM call.
 */
function generateDocSummary(name: string, rawText: string): string {
  const lines = rawText.split('\n').filter((l) => l.trim());
  const wordCount = rawText.split(/\s+/).filter(Boolean).length;

  // Extract key entities
  const emails = rawText.match(/[\w.-]+@[\w.-]+\.\w+/g) || [];
  const urls = rawText.match(/https?:\/\/[^\s]+/g) || [];

  // First non-empty lines as preview
  const preview = lines.slice(0, 3).join(' ').slice(0, 200);

  return JSON.stringify({
    word_count: wordCount,
    line_count: lines.length,
    preview,
    emails_found: emails.length,
    urls_found: urls.length,
    key_phrases: extractKeyPhrases(rawText),
  });
}

async function extractText(buf: Buffer, contentType: string, filename: string): Promise<string> {
  const ext = ('.' + (filename.split('.').pop() || '')).toLowerCase();

  switch (contentType) {
    case 'text/plain':
    case 'text/markdown':
      return buf.toString('utf-8');

    case 'text/html':
      return stripHtml(buf.toString('utf-8'));

    case 'application/pdf':
      return extractPdfText(buf);

    case 'text/csv':
      return csvToText(buf.toString('utf-8'));

    case 'application/json':
      // Pretty-print for readability
      try {
        const parsed = JSON.parse(buf.toString('utf-8'));
        return JSON.stringify(parsed, null, 2);
      } catch {
        return buf.toString('utf-8');
      }

    default:
      return buf.toString('utf-8');
  }
}

export const documentsRouter = new Hono();

// POST /api/documents -- upload a document (multipart)
documentsRouter.post('/', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));

  const contentType = c.req.header('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    return c.json({ error: 'Expected multipart/form-data' }, 400);
  }

  const form = await c.req.raw.formData();
  const fileField = form.get('file');
  if (!fileField || typeof fileField === 'string') {
    return c.json({ error: 'Missing "file" field' }, 400);
  }

  const file = fileField as File;
  const filename = file.name || 'untitled';
  const fileSize = file.size;

  // Optional folder_id to scope the document to a specific folder
  const folderId = (form.get('folder_id') as string | null) || null;

  if (fileSize > MAX_FILE_SIZE) {
    return c.json(
      { error: `File too large (${(fileSize / 1024 / 1024).toFixed(1)} MB). Maximum is 10 MB.` },
      400,
    );
  }

  const resolvedType = resolveContentType(file.type, filename);
  if (!resolvedType) {
    return c.json(
      { error: `Unsupported file type. Accepted: MD, TXT, HTML, PDF, CSV, JSON` },
      400,
    );
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const rawText = await extractText(buf, resolvedType, filename);
  const summary = generateDocSummary(filename, rawText);

  const id = newDocumentId();
  db.prepare(
    'INSERT INTO documents (id, workspace_id, name, content_type, raw_text, file_size, folder_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, workspaceId, filename, resolvedType, rawText, fileSize, folderId, summary);

  // New document -> stale synthesis. Drop the cache so the next
  // GET /api/documents/synthesis regenerates on demand.
  invalidateSynthesis(workspaceId);

  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocumentRecord;

  const warning =
    fileSize > WARN_FILE_SIZE
      ? `Document is large (${(fileSize / 1024 / 1024).toFixed(1)} MB). This may slow down app runs.`
      : undefined;

  return c.json(
    {
      id: row.id,
      name: row.name,
      content_type: row.content_type,
      file_size: row.file_size,
      folder_id: row.folder_id ?? null,
      created_at: row.created_at,
      ...(warning && { warning }),
    },
    201,
  );
});

// GET /api/documents -- list documents in active workspace (no raw_text)
// Optional ?folder_id= filter: "none" for workspace-only (folder_id IS NULL),
// or a specific folder ID. Omit for all documents.
documentsRouter.get('/', (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const folderFilter = c.req.query('folder_id');

  let sql = 'SELECT id, name, content_type, file_size, folder_id, summary, created_at FROM documents WHERE workspace_id = ?';
  const params: unknown[] = [workspaceId];

  if (folderFilter === 'none') {
    sql += ' AND folder_id IS NULL';
  } else if (folderFilter) {
    sql += ' AND folder_id = ?';
    params.push(folderFilter);
  }
  sql += ' ORDER BY created_at DESC';

  const rows = db.prepare(sql).all(...params) as Pick<DocumentRecord, 'id' | 'name' | 'content_type' | 'file_size' | 'folder_id' | 'summary' | 'created_at'>[];
  return c.json(rows);
});

// GET /api/documents/synthesis -- the "What I know about your company"
// cross-document knowledge extraction. Returns the cached synthesis; if no
// cache exists yet (first request, or the cache was invalidated by an
// upload/delete), runs the Gemini pass inline and caches the result.
//
// Must be registered BEFORE the /:id route so it doesn't get captured as a
// document id param.
documentsRouter.get('/synthesis', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  const cached = getCachedSynthesis(workspaceId);
  if (cached) {
    return c.json(cached);
  }
  const fresh = await synthesizeKnowledge(workspaceId);
  return c.json(fresh);
});

// POST /api/documents/synthesis/refresh -- force regenerate
documentsRouter.post('/synthesis/refresh', async (c) => {
  const workspaceId = resolveWorkspaceId(c.req.header('cookie'));
  invalidateSynthesis(workspaceId);
  const fresh = await synthesizeKnowledge(workspaceId);
  return c.json(fresh);
});

// GET /api/documents/:id -- single document with full text
documentsRouter.get('/:id', (c) => {
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocumentRecord | undefined;
  if (!row) return c.json({ error: 'Document not found' }, 404);
  return c.json({
    id: row.id,
    name: row.name,
    content_type: row.content_type,
    raw_text: row.raw_text,
    file_size: row.file_size,
    folder_id: row.folder_id ?? null,
    summary: row.summary ?? null,
    created_at: row.created_at,
  });
});

// DELETE /api/documents/:id
documentsRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  // Look up workspace before deleting so we can invalidate its cache.
  const row = db
    .prepare('SELECT workspace_id FROM documents WHERE id = ?')
    .get(id) as { workspace_id: string } | undefined;
  const { changes } = db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  if (changes === 0) return c.json({ error: 'Document not found' }, 404);
  if (row?.workspace_id) {
    invalidateSynthesis(row.workspace_id);
  }
  return c.json({ ok: true });
});
