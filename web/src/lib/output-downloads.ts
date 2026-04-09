/**
 * Download helpers for OutputPanel. Kept as plain functions so they can be
 * unit-tested without mounting React.
 *
 * Every public function here produces or consumes a Blob. No heuristics about
 * the shape of the data. The caller is responsible for knowing what type it
 * is handing over, based on the manifest declaration.
 */

/**
 * Trigger a browser download for the given data.
 *
 * Accepts either a string (converted to a Blob of the given mime type) or an
 * existing Blob (used as-is).
 */
export function downloadBlob(
  data: string | Blob,
  filename: string,
  mime: string,
): void {
  const blob = typeof data === "string" ? new Blob([data], { type: mime }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Give the browser a tick to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Decode a base64 string (possibly prefixed with a data: URI) into a Blob.
 * Falls back to a generic octet-stream blob if the caller doesn't know the mime.
 */
export function base64ToBlob(base64: string, mime = "application/octet-stream"): Blob {
  let raw = base64;
  const dataMatch = base64.match(/^data:([^;]+);base64,(.*)$/);
  if (dataMatch) {
    mime = dataMatch[1];
    raw = dataMatch[2];
  }
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

/**
 * Quote a single CSV cell. Any value that contains a comma, newline, quote, or
 * carriage return must be wrapped in double-quotes with internal quotes doubled.
 * null/undefined become empty strings.
 */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s: string;
  if (typeof value === "string") s = value;
  else if (typeof value === "number" || typeof value === "boolean") s = String(value);
  else {
    try {
      s = JSON.stringify(value);
    } catch {
      s = String(value);
    }
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Convert an array of row objects to a CSV string with the given column order.
 * If columns is omitted, keys are taken from the first row.
 */
export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  if (rows.length === 0) return "";
  const cols = columns && columns.length > 0 ? columns : Object.keys(rows[0]);
  const header = cols.map(csvCell).join(",");
  const body = rows.map((row) => cols.map((c) => csvCell(row[c])).join(",")).join("\n");
  return `${header}\n${body}`;
}

/**
 * Tiny markdown-to-HTML converter supporting the subset the OpenBlog (and most
 * app-author) outputs use: headings (# through ######), paragraphs, unordered
 * and ordered lists, links [x](y), inline code `x`, fenced code blocks ```,
 * bold **x**, italic *x*, and blockquotes starting with >.
 *
 * This is intentionally small (no dep) because we only need to render trusted
 * app output inline. It escapes HTML first, then lights up markdown tokens.
 */
export function markdownToHtml(md: string): string {
  if (!md) return "";

  // 1. Escape HTML so raw < > & don't leak through.
  const escape = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  // 2. Extract fenced code blocks first so their contents aren't mangled.
  const codeBlocks: string[] = [];
  let src = md.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    const langClass = lang ? ` class="language-${lang}"` : "";
    codeBlocks.push(
      `<pre><code${langClass}>${escape(code.replace(/\n$/, ""))}</code></pre>`,
    );
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 3. Escape everything else.
  src = escape(src);

  // 4. Inline spans: code, bold, italic, links. Applied to whole source so
  //    they work inside list items and headings too.
  const inline = (s: string): string =>
    s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(
        /\[([^\]]+)\]\(([^)\s]+)\)/g,
        '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
      );

  // 5. Walk line-by-line to group paragraphs, lists, headings, blockquotes.
  const lines = src.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\u0000CODEBLOCK_\d+\u0000$/.test(line.trim())) {
      out.push(line.trim());
      i++;
      continue;
    }

    if (line.trim() === "") {
      i++;
      continue;
    }

    // Headings
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote (group consecutive lines). After HTML-escaping, `>` becomes
    // `&gt;`, so we match both the raw and escaped forms.
    if (/^(?:>|&gt;)\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^(?:>|&gt;)\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^(?:>|&gt;)\s?/, ""));
        i++;
      }
      out.push(`<blockquote><p>${inline(quoteLines.join(" "))}</p></blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^[-*+]\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (consume until blank line or block-start)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "") {
      const next = lines[i];
      if (
        /^(#{1,6})\s+/.test(next) ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^(?:>|&gt;)\s?/.test(next) ||
        /^\u0000CODEBLOCK_\d+\u0000$/.test(next.trim())
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    out.push(`<p>${inline(paraLines.join(" "))}</p>`);
  }

  // 6. Splice fenced code blocks back in.
  return out
    .join("\n")
    .replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idx) => codeBlocks[Number(idx)] || "");
}

/**
 * Wrap an HTML fragment in a printable full document. Used for "Print to PDF"
 * and for the markdown -> html download.
 */
export function wrapHtmlDocument(bodyHtml: string, title = "Output"): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title.replace(/</g, "&lt;")}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; color: #1a1a1a; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin-top: 1.5em; }
  h1 { font-size: 2em; }
  h2 { font-size: 1.5em; }
  h3 { font-size: 1.25em; }
  p { margin: 0.75em 0; }
  code { background: #f4f4f5; padding: 0.15em 0.3em; border-radius: 4px; font-size: 0.9em; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  pre { background: #f4f4f5; padding: 1em; border-radius: 6px; overflow-x: auto; }
  pre code { background: transparent; padding: 0; }
  blockquote { border-left: 3px solid #d4d4d8; padding-left: 1em; color: #52525b; margin: 1em 0; }
  a { color: #2563eb; }
  ul, ol { padding-left: 1.5em; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #e4e4e7; padding: 0.5em; text-align: left; }
  th { background: #f4f4f5; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

/**
 * Open a hidden iframe, write the full HTML document into it, then trigger
 * the browser print dialog. User picks "Save as PDF" in the OS dialog.
 */
export function printHtml(html: string): void {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  // Wait for the iframe to paint, then print.
  const win = iframe.contentWindow;
  if (!win) {
    document.body.removeChild(iframe);
    return;
  }
  win.focus();
  setTimeout(() => {
    try {
      win.print();
    } catch {
      // ignore
    }
    // Remove the iframe after the print dialog closes.
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1500);
  }, 200);
}

/**
 * Narrow guard for the `file` output shape. An app may return either a bare
 * base64 string, or an object with metadata. We accept both.
 */
export type FileOutputValue =
  | string
  | {
      filename?: string;
      content_type?: string;
      base64?: string;
      size?: number;
    };

export function resolveFileOutput(
  value: FileOutputValue,
  fallbackName: string,
): { filename: string; mime: string; base64: string; size: number | null } {
  if (typeof value === "string") {
    return {
      filename: `${fallbackName}.bin`,
      mime: "application/octet-stream",
      base64: value,
      size: null,
    };
  }
  return {
    filename: value.filename || `${fallbackName}.bin`,
    mime: value.content_type || "application/octet-stream",
    base64: value.base64 || "",
    size: typeof value.size === "number" ? value.size : null,
  };
}

/**
 * Format a byte count as a human-readable string (1.2 MB, 345 kB, ...).
 */
export function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
