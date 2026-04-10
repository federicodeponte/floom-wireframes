import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { DocumentDetail, DocumentSummary, FolderSummary } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FileText, Trash2, Upload, X, FolderOpen } from "lucide-react";

const TYPE_LABELS: Record<string, string> = {
  "text/plain": "TXT",
  "text/markdown": "MD",
  "text/html": "HTML",
  "application/pdf": "PDF",
  "text/csv": "CSV",
  "application/json": "JSON",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function Documents() {
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<DocumentDetail | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  // Upload target: "" = workspace (no folder), or a folder ID
  const [uploadFolderId, setUploadFolderId] = useState<string>("");
  // Filter: "" = all, "none" = workspace only, or a folder ID
  const [filterFolderId, setFilterFolderId] = useState<string>("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    const fParam = filterFolderId || undefined;
    api
      .listDocuments(fParam)
      .then(setDocs)
      .catch((e: Error) => setErr(e.message));
  }, [filterFolderId]);

  useEffect(() => {
    api.listFolders().then(setFolders).catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const folderMap = new Map(folders.map((f) => [f.id, f.name]));

  async function handleUpload(files: FileList | File[]) {
    setErr(null);
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        await api.uploadDocument(file, uploadFolderId || undefined);
      }
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function handleDelete(doc: DocumentSummary) {
    if (!confirm(`Delete "${doc.name}"?`)) return;
    try {
      await api.deleteDocument(doc.id);
      if (preview?.id === doc.id) setPreview(null);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handlePreview(doc: DocumentSummary) {
    if (preview?.id === doc.id) {
      setPreview(null);
      return;
    }
    setLoadingPreview(true);
    try {
      const detail = await api.getDocument(doc.id);
      setPreview(detail);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoadingPreview(false);
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) {
      handleUpload(e.dataTransfer.files);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Knowledge</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Upload documents to provide context to your apps at runtime. Apps with{" "}
          <code className="text-xs bg-muted px-1 py-0.5 rounded">
            knowledge_enabled: true
          </code>{" "}
          in their manifest receive these documents as the{" "}
          <code className="text-xs bg-muted px-1 py-0.5 rounded">
            _knowledge
          </code>{" "}
          parameter.
        </p>
      </div>

      {/* Upload area */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Upload document</CardTitle>
        </CardHeader>
        <CardContent>
          {/* Folder scope selector for uploads */}
          {folders.length > 0 && (
            <div className="mb-3 flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Upload to:</span>
              <select
                value={uploadFolderId}
                onChange={(e) => setUploadFolderId(e.target.value)}
                className="text-xs border border-border rounded px-2 py-1 bg-background"
              >
                <option value="">All apps (workspace)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} folder
                  </option>
                ))}
              </select>
            </div>
          )}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
              dragOver
                ? "border-foreground/30 bg-muted/50"
                : "border-border hover:border-foreground/20"
            }`}
          >
            <Upload className="size-8 mx-auto text-muted-foreground mb-3" />
            <p className="text-sm text-muted-foreground mb-1">
              Drag and drop files here, or{" "}
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="text-foreground underline underline-offset-2 hover:opacity-70"
                disabled={uploading}
              >
                browse
              </button>
            </p>
            <p className="text-xs text-muted-foreground">
              Supported: MD, TXT, HTML, PDF, CSV, JSON (max 10 MB)
            </p>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              accept=".md,.txt,.html,.htm,.pdf,.csv,.json"
              multiple
              onChange={(e) => {
                if (e.target.files?.length) handleUpload(e.target.files);
              }}
            />
            {uploading && (
              <p className="text-xs text-muted-foreground mt-2">Uploading...</p>
            )}
          </div>
          {err && <p className="text-xs text-destructive mt-2">{err}</p>}
        </CardContent>
      </Card>

      {/* Document list */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-medium">
            Documents ({docs.length})
          </h2>
          {folders.length > 0 && (
            <select
              value={filterFolderId}
              onChange={(e) => setFilterFolderId(e.target.value)}
              className="text-xs border border-border rounded px-2 py-1 bg-background"
            >
              <option value="">All</option>
              <option value="none">Workspace only</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {docs.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No documents uploaded yet.
          </p>
        ) : (
          <div className="rounded-lg border border-border bg-card">
            {docs.map((doc) => (
              <div key={doc.id}>
                <div className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0">
                  <button
                    type="button"
                    onClick={() => handlePreview(doc)}
                    className="flex items-center gap-2 min-w-0 text-left hover:opacity-70 transition-opacity"
                  >
                    <FileText className="size-4 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">
                        {doc.name}
                      </p>
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1 flex-wrap">
                        <span>{TYPE_LABELS[doc.content_type] || doc.content_type}</span>
                        <span>{"\u00b7"}</span>
                        <span>{formatBytes(doc.file_size)}</span>
                        <span>{"\u00b7"}</span>
                        <span>{new Date(doc.created_at).toLocaleString()}</span>
                        <span>{"\u00b7"}</span>
                        {doc.folder_id ? (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 text-[10px]">
                            <FolderOpen className="size-2.5" />
                            {folderMap.get(doc.folder_id) || "Folder"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0 rounded bg-muted text-muted-foreground text-[10px]">
                            Workspace
                          </span>
                        )}
                      </p>
                    </div>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => handleDelete(doc)}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
                {preview?.id === doc.id && (
                  <div className="px-3 py-2 border-b border-border bg-muted/30">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        Document summary
                      </span>
                      <button
                        type="button"
                        onClick={() => setPreview(null)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                    {/* Structured summary */}
                    {(() => {
                      const summary = doc.summary ?? preview.summary;
                      if (summary) {
                        try {
                          const s = JSON.parse(summary) as {
                            word_count?: number;
                            line_count?: number;
                            preview?: string;
                            emails_found?: number;
                            urls_found?: number;
                            key_phrases?: string[];
                          };
                          return (
                            <div className="mb-2 space-y-2">
                              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                                {s.word_count != null && (
                                  <span>{s.word_count.toLocaleString()} words</span>
                                )}
                                {s.line_count != null && (
                                  <span>{s.line_count.toLocaleString()} lines</span>
                                )}
                                {(s.emails_found ?? 0) > 0 && (
                                  <span>{s.emails_found} emails</span>
                                )}
                                {(s.urls_found ?? 0) > 0 && (
                                  <span>{s.urls_found} URLs</span>
                                )}
                              </div>
                              {s.key_phrases && s.key_phrases.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {s.key_phrases.map((p) => (
                                    <span
                                      key={p}
                                      className="inline-flex items-center h-5 px-2 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 text-[10px] font-medium"
                                    >
                                      {p}
                                    </span>
                                  ))}
                                </div>
                              )}
                              {s.preview && (
                                <p className="text-xs text-muted-foreground italic line-clamp-3">
                                  {s.preview}
                                </p>
                              )}
                            </div>
                          );
                        } catch {
                          // fall through to raw text
                        }
                      }
                      return null;
                    })()}
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground hover:text-foreground mb-1">
                        Raw text
                      </summary>
                      <pre className="whitespace-pre-wrap max-h-64 overflow-y-auto font-mono bg-card rounded p-2 border border-border">
                        {preview.raw_text.length > 5000
                          ? preview.raw_text.slice(0, 5000) + "\n\n... (truncated)"
                          : preview.raw_text}
                      </pre>
                    </details>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {loadingPreview && (
        <p className="text-xs text-muted-foreground">Loading preview...</p>
      )}
    </div>
  );
}
