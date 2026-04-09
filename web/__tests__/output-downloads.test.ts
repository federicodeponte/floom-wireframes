import { describe, it, expect } from "vitest";
import {
  toCsv,
  markdownToHtml,
  resolveFileOutput,
  formatBytes,
  base64ToBlob,
  wrapHtmlDocument,
} from "../src/lib/output-downloads";

describe("toCsv", () => {
  it("produces a header + rows with the given column order", () => {
    const csv = toCsv(
      [
        { a: 1, b: 2 },
        { a: 3, b: 4 },
      ],
      ["a", "b"],
    );
    expect(csv).toBe("a,b\n1,2\n3,4");
  });

  it("quotes cells that contain commas, newlines, or quotes", () => {
    const csv = toCsv([{ name: "Smith, John", note: 'He said "hi"\nand left' }]);
    expect(csv).toContain('"Smith, John"');
    expect(csv).toContain('"He said ""hi""\nand left"');
  });

  it("returns empty string for empty rows", () => {
    expect(toCsv([])).toBe("");
  });

  it("JSON-encodes object cells", () => {
    const csv = toCsv([{ tags: ["a", "b"] }]);
    expect(csv).toBe("tags\n\"[\"\"a\"\",\"\"b\"\"]\"");
  });
});

describe("markdownToHtml", () => {
  it("renders headings", () => {
    expect(markdownToHtml("# Hello")).toContain("<h1>Hello</h1>");
    expect(markdownToHtml("### Sub")).toContain("<h3>Sub</h3>");
  });

  it("renders bold and italic", () => {
    const html = markdownToHtml("**bold** and *italic*");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
  });

  it("renders links with target=_blank", () => {
    const html = markdownToHtml("[Floom](https://floom.dev)");
    expect(html).toContain('<a href="https://floom.dev" target="_blank" rel="noopener noreferrer">Floom</a>');
  });

  it("renders unordered lists", () => {
    const html = markdownToHtml("- one\n- two\n- three");
    expect(html).toMatch(/<ul><li>one<\/li><li>two<\/li><li>three<\/li><\/ul>/);
  });

  it("renders ordered lists", () => {
    const html = markdownToHtml("1. one\n2. two");
    expect(html).toMatch(/<ol><li>one<\/li><li>two<\/li><\/ol>/);
  });

  it("renders inline code", () => {
    expect(markdownToHtml("use `npm test`")).toContain("<code>npm test</code>");
  });

  it("renders fenced code blocks", () => {
    const html = markdownToHtml("```js\nconst x = 1\n```");
    expect(html).toContain("<pre><code");
    expect(html).toContain("const x = 1");
  });

  it("renders blockquotes", () => {
    expect(markdownToHtml("> quoted")).toContain("<blockquote><p>quoted</p></blockquote>");
  });

  it("escapes raw HTML in source", () => {
    expect(markdownToHtml("<script>alert(1)</script>")).not.toContain("<script>");
  });
});

describe("resolveFileOutput", () => {
  it("handles bare string as base64 binary", () => {
    const r = resolveFileOutput("SGVsbG8=", "greeting");
    expect(r.filename).toBe("greeting.bin");
    expect(r.mime).toBe("application/octet-stream");
    expect(r.base64).toBe("SGVsbG8=");
    expect(r.size).toBeNull();
  });

  it("reads filename/mime/size from an object", () => {
    const r = resolveFileOutput(
      { filename: "report.xlsx", content_type: "application/vnd.ms-excel", base64: "AA==", size: 2048 },
      "fallback",
    );
    expect(r.filename).toBe("report.xlsx");
    expect(r.mime).toBe("application/vnd.ms-excel");
    expect(r.size).toBe(2048);
  });
});

describe("formatBytes", () => {
  it("formats bytes correctly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 kB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
  });

  it("returns empty string for null", () => {
    expect(formatBytes(null)).toBe("");
  });
});

describe("base64ToBlob", () => {
  it("decodes a plain base64 string", () => {
    const blob = base64ToBlob("SGVsbG8=", "text/plain");
    expect(blob.size).toBe(5);
    expect(blob.type).toBe("text/plain");
  });

  it("respects a data URI prefix's mime", () => {
    const blob = base64ToBlob("data:image/png;base64,SGVsbG8=");
    expect(blob.type).toBe("image/png");
  });
});

describe("wrapHtmlDocument", () => {
  it("wraps body HTML in a full document", () => {
    const doc = wrapHtmlDocument("<p>hi</p>", "Test");
    expect(doc).toContain("<!doctype html>");
    expect(doc).toContain("<title>Test</title>");
    expect(doc).toContain("<p>hi</p>");
  });
});
