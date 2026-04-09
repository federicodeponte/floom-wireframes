/**
 * Smart file parser for manifest inputs with `parse_to`.
 *
 * Converts uploaded files (CSV, JSON, HTML, PDF, TXT, MD) into structured
 * data (JSON objects/arrays) or plain text before passing to the app runtime.
 */

// ---------------------------------------------------------------------------
// CSV parser (no external dependency)
// ---------------------------------------------------------------------------

/**
 * Parse a single CSV line, respecting quoted fields.
 * Handles double-quoted fields with embedded commas and escaped quotes ("").
 */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"') {
        // Peek ahead: escaped quote ("") or end of quoted field
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += ch;
        i++;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
        i++;
      } else if (ch === ',') {
        fields.push(current);
        current = '';
        i++;
      } else {
        current += ch;
        i++;
      }
    }
  }

  fields.push(current);
  return fields.map((f) => f.trim());
}

function csvToJson(csv: string): Record<string, string>[] {
  const lines = csv.split('\n').filter((l) => l.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = values[i] || '';
    });
    return obj;
  });
}

// ---------------------------------------------------------------------------
// HTML stripping (no external dependency)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// PDF text extraction (uses pdf-parse, optional)
// ---------------------------------------------------------------------------

async function extractPdfText(content: Buffer): Promise<string> {
  try {
    const pdf = (await import('pdf-parse')).default;
    const data = await pdf(content);
    return data.text;
  } catch {
    return '[PDF parsing unavailable. Install pdf-parse for PDF text extraction.]';
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export type ParseTo = 'json' | 'text';

/**
 * Parse a file's content based on the `parse_to` directive from the manifest.
 *
 * @param content  Raw file content as a Buffer or UTF-8 string
 * @param filename Original filename (used to determine extension)
 * @param parseTo  Target format: "json", "text", or null (pass-through)
 * @returns        Parsed result matching the requested format
 */
export async function parseFile(
  content: Buffer | string,
  filename: string,
  parseTo: ParseTo | null,
): Promise<unknown> {
  if (!parseTo) return content; // pass through

  const ext = filename.split('.').pop()?.toLowerCase();

  if (parseTo === 'json') {
    switch (ext) {
      case 'json':
        return JSON.parse(typeof content === 'string' ? content : content.toString('utf-8'));
      case 'csv':
        return csvToJson(typeof content === 'string' ? content : content.toString('utf-8'));
      case 'html':
      case 'htm':
        return { text: stripHtml(typeof content === 'string' ? content : content.toString('utf-8')) };
      case 'pdf':
        return { text: await extractPdfText(Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8')) };
      case 'txt':
      case 'md':
        return { text: typeof content === 'string' ? content : content.toString('utf-8') };
      default:
        return { text: typeof content === 'string' ? content : content.toString('utf-8') };
    }
  }

  if (parseTo === 'text') {
    switch (ext) {
      case 'html':
      case 'htm':
        return stripHtml(typeof content === 'string' ? content : content.toString('utf-8'));
      case 'pdf':
        return await extractPdfText(Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8'));
      default:
        return typeof content === 'string' ? content : content.toString('utf-8');
    }
  }

  return content;
}
