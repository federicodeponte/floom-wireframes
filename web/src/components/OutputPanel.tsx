import { useState, useEffect, useMemo, useRef } from "react";
import {
  Download,
  Clock,
  Key,
  XCircle,
  Copy,
  Check,
  FileJson,
  FileSpreadsheet,
  FileText,
  Printer,
  File,
  Maximize2,
  Image as ImageIcon,
  RefreshCw,
} from "lucide-react";
import { StatusDot } from "@/components/ui/StatusDot";
import { detectImageFormat } from "@/lib/detectImageFormat";
import * as XLSX from "xlsx";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  downloadBlob,
  toCsv,
  markdownToHtml,
  wrapHtmlDocument,
  printHtml,
  base64ToBlob,
  resolveFileOutput,
  formatBytes,
} from "@/lib/output-downloads";
import type { FileOutputValue } from "@/lib/output-downloads";

export type RunStatus = "pending" | "running" | "success" | "error" | "timeout";
export type ErrorType =
  | "timeout"
  | "syntax_error"
  | "runtime_error"
  | "missing_secret"
  | "oom"
  | "invalid_action"
  | "build_error"
  | null;

export type RunViewModel = {
  id: string;
  status: RunStatus;
  outputs: Record<string, unknown> | null;
  logs: string;
  error_type: ErrorType;
  error: string | null;
  duration_ms: number | null;
  started_at: string; // ISO
  action: string;
};

export type ManifestOutputType =
  | "text"
  | "json"
  | "table"
  | "number"
  | "html"
  | "markdown"
  | "pdf"
  | "image"
  | "file";

export type ManifestOutput = {
  name: string;
  label: string;
  type: ManifestOutputType;
  description?: string;
};

// ---------------------------------------------------------------------------
// Reusable tiny buttons
// ---------------------------------------------------------------------------

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {copied ? "Copied!" : "Copy"}
    </Button>
  );
}

function DownloadButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <Button variant="ghost" size="xs" onClick={onClick}>
      {icon ?? <Download className="size-3" />}
      {label}
    </Button>
  );
}

function PrintButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="xs" onClick={onClick}>
      <Printer className="size-3" />
      {label}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Main panel
// ---------------------------------------------------------------------------

export function OutputPanel({
  run,
  outputSchema = [],
  appId,
  streamUrl,
  feedbackEnabled,
  onRefine,
}: {
  run: RunViewModel | null;
  outputSchema?: ManifestOutput[];
  appId?: string;
  /** Override the SSE stream URL. When set, used instead of the default /api/stream/:appId/... path. */
  streamUrl?: string;
  feedbackEnabled?: boolean;
  onRefine?: (parentRunId: string, feedback: string) => void;
}) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!run || run.status !== "running") {
      setElapsed(0);
      return;
    }
    const start = parseServerTimestamp(run.started_at);
    if (start === null) {
      setElapsed(0);
      return;
    }
    const tick = () => {
      setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [run]);

  if (!run) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[260px] p-8 text-center">
        <div className="text-muted-foreground/30 text-4xl mb-3">&rarr;</div>
        <p className="text-sm text-muted-foreground">
          Run this app to see output here
        </p>
      </div>
    );
  }

  if (run.status === "pending" || run.status === "running") {
    return (
      <div className="flex flex-col min-h-[260px] p-8">
        <div className="space-y-3 text-center flex flex-col items-center">
          <StatusDot status="running" size="sm" />
          <p className="text-sm text-foreground font-medium">
            {run.status === "pending" ? "Queued..." : "Running..."}
          </p>
          {run.status === "running" && (
            <p className="text-xs text-muted-foreground">{elapsed}s elapsed</p>
          )}
        </div>
        {run.status === "running" && (appId || streamUrl) ? (
          <StreamingLogs appId={appId} runId={run.id} streamUrl={streamUrl} />
        ) : (
          <div className="mt-4 space-y-2 w-48 mx-auto">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        )}
      </div>
    );
  }

  if (run.status === "timeout") {
    return (
      <div className="p-4">
        <Alert>
          <Clock className="size-4 text-amber-500" />
          <AlertTitle>App timed out</AlertTitle>
          <AlertDescription>
            The run exceeded the configured timeout. Reduce the workload or
            increase RUNNER_TIMEOUT.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (run.status === "error") {
    return <ErrorOutput run={run} />;
  }

  return (
    <>
      <SuccessOutput run={run} outputSchema={outputSchema} />
      {feedbackEnabled && onRefine && (
        <FeedbackSection runId={run.id} onRefine={onRefine} />
      )}
    </>
  );
}

function FeedbackSection({
  runId,
  onRefine,
}: {
  runId: string;
  onRefine: (parentRunId: string, feedback: string) => void;
}) {
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function handleRefine() {
    if (!feedback.trim()) return;
    setSubmitting(true);
    onRefine(runId, feedback.trim());
    // Reset after dispatching; the parent will show the new run.
    setFeedback("");
    setSubmitting(false);
  }

  return (
    <div className="border-t border-border mx-4 pt-4 pb-2 space-y-3">
      <label className="text-xs font-medium text-muted-foreground" htmlFor={`feedback-${runId}`}>
        How should this be improved?
      </label>
      <textarea
        id={`feedback-${runId}`}
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/40 min-h-[72px] resize-y"
        placeholder="Make it shorter, focus on pricing, add more examples..."
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        rows={3}
      />
      <button
        type="button"
        disabled={!feedback.trim() || submitting}
        onClick={handleRefine}
        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        <RefreshCw className="size-3.5" />
        Refine
      </button>
    </div>
  );
}

function StreamingLogs({ appId, runId, streamUrl }: { appId?: string; runId: string; streamUrl?: string }) {
  const [lines, setLines] = useState<
    Array<{ line: string; stream: string; timestamp: number }>
  >([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const url = streamUrl
      ?? `/api/stream/${encodeURIComponent(appId!)}/runs/${encodeURIComponent(runId)}/stream`;
    const es = new EventSource(url);

    es.addEventListener("log", (e) => {
      const entry = JSON.parse(e.data);
      setLines((prev) => [...prev, entry]);
    });

    es.addEventListener("done", () => {
      es.close();
    });

    es.onerror = () => {
      es.close();
    };

    return () => es.close();
  }, [appId, runId, streamUrl]);

  // Auto-scroll to bottom
  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
  }, [lines]);

  return (
    <div className="mt-4 mx-4">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1.5 font-medium">
        Live logs
      </div>
      <div
        ref={scrollRef}
        className="max-h-[300px] min-h-[120px] overflow-y-auto bg-muted rounded-lg p-3 font-mono text-xs"
      >
        {lines.length === 0 ? (
          <div className="text-muted-foreground/70 italic">
            Waiting for logs&hellip;
          </div>
        ) : (
          lines.map((l, i) => (
            <div
              key={i}
              className={
                l.stream === "stderr"
                  ? "text-amber-600 whitespace-pre-wrap break-words"
                  : "text-muted-foreground whitespace-pre-wrap break-words"
              }
            >
              {l.line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function ErrorOutput({ run }: { run: RunViewModel }) {
  const [showLogs, setShowLogs] = useState(false);

  const errorMessages: Record<
    string,
    { icon: React.ReactNode; title: string; detail: string }
  > = {
    missing_secret: {
      icon: <Key className="size-4 text-destructive" />,
      title: run.error || "Missing API key",
      detail: "Add it in Settings, then re-run.",
    },
    runtime_error: {
      icon: <XCircle className="size-4 text-destructive" />,
      title: "Runtime error",
      detail: run.error || "The app raised an exception.",
    },
    syntax_error: {
      icon: <XCircle className="size-4 text-destructive" />,
      title: "Syntax error in app code",
      detail: run.error || "Fix the code and redeploy.",
    },
    invalid_action: {
      icon: <XCircle className="size-4 text-destructive" />,
      title: "Unknown action",
      detail: run.error || "Action name not found in the manifest.",
    },
    oom: {
      icon: <XCircle className="size-4 text-destructive" />,
      title: "Out of memory",
      detail: "Increase RUNNER_MEMORY and try again.",
    },
    build_error: {
      icon: <XCircle className="size-4 text-destructive" />,
      title: "Build error",
      detail: run.error || "Docker build failed.",
    },
  };

  const errInfo =
    errorMessages[run.error_type ?? "runtime_error"] ??
    errorMessages.runtime_error;

  const detailText = run.logs || run.error;

  return (
    <div className="p-4 space-y-3">
      <Alert variant="destructive">
        {errInfo.icon}
        <AlertTitle>{errInfo.title}</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{errInfo.detail}</p>
          {detailText && detailText !== errInfo.detail && (
            <div className="mt-2">
              <button
                onClick={() => setShowLogs(!showLogs)}
                className="text-xs text-destructive/80 hover:text-destructive underline"
                type="button"
              >
                {showLogs ? "Hide details" : "Show details"}
              </button>
              {showLogs && (
                <ScrollArea className="mt-2 max-h-48">
                  <pre className="text-xs bg-destructive/5 p-2 rounded overflow-x-auto whitespace-pre-wrap break-words">
                    {detailText}
                  </pre>
                </ScrollArea>
              )}
            </div>
          )}
        </AlertDescription>
      </Alert>
    </div>
  );
}

function SuccessOutput({
  run,
  outputSchema,
}: {
  run: RunViewModel;
  outputSchema: ManifestOutput[];
}) {
  const outputs = run.outputs;
  if (!outputs) return null;

  const entries = Object.entries(outputs);
  const attrLine = `Action "${run.action}" \u00B7 ${formatTime(run.started_at)}${
    run.duration_ms ? ` \u00B7 ${(run.duration_ms / 1000).toFixed(2)}s` : ""
  }`;

  // If multiple outputs and one is html, promote it as primary
  const hasMultiple = entries.length > 1;
  const htmlEntry = hasMultiple
    ? entries.find(([key]) => {
        const mo = outputSchema.find((o) => o.name === key);
        return mo?.type === "html";
      })
    : null;
  const primaryKey = htmlEntry ? htmlEntry[0] : null;
  const secondaryEntries = primaryKey
    ? entries.filter(([key]) => key !== primaryKey)
    : [];

  if (primaryKey && htmlEntry) {
    const manifestOut = outputSchema.find((o) => o.name === primaryKey);
    return (
      <div className="p-4 space-y-4">
        {/* Primary HTML output: full width */}
        <OutputBlock
          name={primaryKey}
          value={htmlEntry[1]}
          manifestType={manifestOut?.type}
        />

        {/* Download row for all outputs */}
        <DownloadRow entries={entries} outputSchema={outputSchema} />

        {/* Secondary outputs: collapsible */}
        {secondaryEntries.length > 0 && (
          <div className="space-y-2">
            {secondaryEntries.map(([key, value]) => {
              const mo = outputSchema.find((o) => o.name === key);
              return (
                <CollapsibleOutput
                  key={key}
                  name={key}
                  value={value}
                  manifestType={mo?.type}
                />
              );
            })}
          </div>
        )}

        <p className="text-xs text-muted-foreground mt-2">{attrLine}</p>
      </div>
    );
  }

  // Default: render all equally (single output or no html primary)
  return (
    <div className="p-4 space-y-4">
      {entries.map(([key, value]) => {
        const manifestOut = outputSchema.find((o) => o.name === key);
        return (
          <OutputBlock
            key={key}
            name={key}
            value={value}
            manifestType={manifestOut?.type}
          />
        );
      })}
      <p className="text-xs text-muted-foreground mt-2">{attrLine}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Download row: shows download buttons for ALL output types (always visible)
// ---------------------------------------------------------------------------

function DownloadRow({
  entries,
  outputSchema,
}: {
  entries: [string, unknown][];
  outputSchema: ManifestOutput[];
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap border-t border-border pt-2">
      <span className="text-xs text-muted-foreground mr-1">Download:</span>
      {entries.map(([key, value]) => {
        const mo = outputSchema.find((o) => o.name === key);
        const type = mo?.type;
        if (type === "html" && typeof value === "string") {
          return (
            <DownloadButton
              key={key}
              label="HTML"
              icon={<Download className="size-3" />}
              onClick={() => downloadBlob(value, `${key}.html`, "text/html")}
            />
          );
        }
        if (type === "markdown" && typeof value === "string") {
          return (
            <DownloadButton
              key={key}
              label="Markdown"
              icon={<Download className="size-3" />}
              onClick={() => downloadBlob(value, `${key}.md`, "text/markdown")}
            />
          );
        }
        if (type === "json") {
          return (
            <DownloadButton
              key={key}
              label="JSON"
              icon={<Download className="size-3" />}
              onClick={() =>
                downloadBlob(
                  JSON.stringify(value, null, 2),
                  `${key}.json`,
                  "application/json",
                )
              }
            />
          );
        }
        if ((type === "text" || !type) && typeof value === "string") {
          return (
            <DownloadButton
              key={key}
              label={`${key}.txt`}
              icon={<Download className="size-3" />}
              onClick={() => downloadBlob(value, `${key}.txt`, "text/plain")}
            />
          );
        }
        return null;
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Collapsible output (for secondary outputs when HTML is primary)
// ---------------------------------------------------------------------------

function CollapsibleOutput({
  name,
  value,
  manifestType,
}: {
  name: string;
  value: unknown;
  manifestType?: ManifestOutputType;
}) {
  const [open, setOpen] = useState(false);

  const typeLabel = manifestType
    ? `${manifestType.charAt(0).toUpperCase()}${manifestType.slice(1)} source`
    : name.replace(/_/g, " ");

  return (
    <div className="rounded-lg border border-border">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        <span className={`transition-transform ${open ? "rotate-90" : ""}`}>
          &#9654;
        </span>
        <span className="font-medium text-xs uppercase tracking-wide">
          {typeLabel}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          <OutputBlock name={name} value={value} manifestType={manifestType} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// OutputBlock with expand/fullscreen
// ---------------------------------------------------------------------------

export function OutputBlock({
  name,
  value,
  manifestType,
}: {
  name: string;
  value: unknown;
  manifestType?: ManifestOutputType;
}) {
  const [expanded, setExpanded] = useState(false);

  const content = renderOutputContent(name, value, manifestType);

  return (
    <>
      <div className="relative group">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="absolute top-0 right-0 p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground"
          title="Expand"
        >
          <Maximize2 className="size-3.5" />
        </button>
        {content}
      </div>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="sm:max-w-5xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{name.replace(/_/g, " ")}</DialogTitle>
          </DialogHeader>
          {content}
        </DialogContent>
      </Dialog>
    </>
  );
}

function renderOutputContent(
  name: string,
  value: unknown,
  manifestType?: ManifestOutputType,
): React.ReactNode {
  // Manifest-declared types take priority over duck typing.
  if (manifestType === "markdown" && typeof value === "string") {
    return <MarkdownOutput label={name} value={value} />;
  }
  if (manifestType === "file") {
    return <FileOutput label={name} value={value} />;
  }
  if (manifestType === "html" && typeof value === "string") {
    return <HtmlOutput label={name} html={value} />;
  }
  if (manifestType === "pdf" && typeof value === "string") {
    return <PdfOutput label={name} base64={value} />;
  }
  if (manifestType === "image" && typeof value === "string") {
    return <ImageOutput label={name} base64={value} />;
  }
  if (manifestType === "json") {
    return <JsonOutput label={name} value={value} />;
  }
  if (
    manifestType === "table" &&
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === "object" &&
    value[0] !== null
  ) {
    return (
      <TableOutput label={name} rows={value as Record<string, unknown>[]} />
    );
  }
  if (manifestType === "number" && typeof value === "number") {
    return <NumberOutput label={name} value={value} />;
  }
  if (manifestType === "text" && typeof value === "string") {
    return <TextOutput label={name} value={value} />;
  }

  // --- Duck-typing fallbacks (no manifest type) ---

  if (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === "object" &&
    value[0] !== null
  ) {
    return (
      <TableOutput label={name} rows={value as Record<string, unknown>[]} />
    );
  }

  if (typeof value === "number") {
    return <NumberOutput label={name} value={value} />;
  }

  if (typeof value === "string") {
    if (value.startsWith("JVBER") && value.length > 100) {
      return <PdfOutput label={name} base64={value} />;
    }
    return <TextOutput label={name} value={value} />;
  }

  return <JsonOutput label={name} value={value} />;
}

// ---------------------------------------------------------------------------
// Per-type renderers
// ---------------------------------------------------------------------------

function TextOutput({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
        {label.replace(/_/g, " ")}
      </p>
      <div className="text-sm text-foreground whitespace-pre-wrap">{value}</div>
      <div className="flex items-center gap-2 mt-2">
        <CopyButton text={value} />
        <DownloadButton
          label=".txt"
          icon={<FileText className="size-3" />}
          onClick={() => downloadBlob(value, `${label}.txt`, "text/plain")}
        />
      </div>
    </div>
  );
}

function NumberOutput({ label, value }: { label: string; value: number }) {
  return (
    <Card size="sm">
      <CardContent>
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
          {label.replace(/_/g, " ")}
        </p>
        <p className="text-3xl sm:text-5xl font-bold text-foreground tabular-nums break-all">
          {value.toLocaleString()}
        </p>
        <div className="flex items-center gap-2 mt-2">
          <CopyButton text={String(value)} />
        </div>
      </CardContent>
    </Card>
  );
}

function JsonOutput({ label, value }: { label: string; value: unknown }) {
  const json = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
        {label.replace(/_/g, " ")}
      </p>
      <pre className="text-xs text-muted-foreground bg-muted p-3 rounded overflow-x-auto max-h-[500px] overflow-y-auto">
        {json}
      </pre>
      <div className="flex items-center gap-2 mt-2">
        <CopyButton text={json} />
        <DownloadButton
          label=".json"
          icon={<FileJson className="size-3" />}
          onClick={() => downloadBlob(json, `${label}.json`, "application/json")}
        />
      </div>
    </div>
  );
}

function MarkdownOutput({ label, value }: { label: string; value: string }) {
  const html = useMemo(() => markdownToHtml(value), [value]);
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
        {label.replace(/_/g, " ")}
      </p>
      <div
        className="prose prose-sm max-w-none"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <div className="flex items-center gap-2 mt-2">
        <CopyButton text={value} />
        <DownloadButton
          label=".md"
          icon={<FileText className="size-3" />}
          onClick={() => downloadBlob(value, `${label}.md`, "text/markdown")}
        />
        <DownloadButton
          label=".html"
          icon={<FileText className="size-3" />}
          onClick={() => {
            const doc = wrapHtmlDocument(html, label);
            downloadBlob(doc, `${label}.html`, "text/html");
          }}
        />
        <PrintButton
          label="Print"
          onClick={() => printHtml(wrapHtmlDocument(html, label))}
        />
      </div>
    </div>
  );
}

function FileOutput({ label, value }: { label: string; value: unknown }) {
  const file = useMemo(
    () => resolveFileOutput(value as FileOutputValue, label),
    [value, label],
  );
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
        {label.replace(/_/g, " ")}
      </p>
      <Card size="sm">
        <CardContent>
          <div className="flex items-center gap-3">
            <File className="size-8 text-muted-foreground shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{file.filename}</p>
              {file.size !== null && (
                <p className="text-xs text-muted-foreground">
                  {formatBytes(file.size)}
                </p>
              )}
              <p className="text-xs text-muted-foreground">{file.mime}</p>
            </div>
            <DownloadButton
              label="Download"
              icon={<Download className="size-3" />}
              onClick={() => {
                const blob = base64ToBlob(file.base64, file.mime);
                downloadBlob(blob, file.filename, file.mime);
              }}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Stringify a table cell value safely. Objects/arrays are JSON-encoded so we
 * never render "[object Object]". null/undefined become empty strings.
 */
function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function linkify(text: string): string {
  const escaped = escapeHtml(text);
  return escaped.replace(
    /(https?:\/\/[^\s<>&"'`,;)}\]]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>',
  );
}

function HtmlOutput({ label, html }: { label: string; html: string }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
        {label.replace(/_/g, " ")}
      </p>
      <Card className="overflow-hidden p-0">
        <iframe
          srcDoc={html}
          sandbox="allow-scripts"
          className="w-full h-96 bg-background"
          title={label}
        />
      </Card>
      <div className="flex items-center gap-2 mt-2">
        <DownloadButton
          label=".html"
          icon={<FileText className="size-3" />}
          onClick={() => downloadBlob(html, `${label}.html`, "text/html")}
        />
        <PrintButton
          label="Print"
          onClick={() => printHtml(html)}
        />
      </div>
    </div>
  );
}

function PdfOutput({ label, base64 }: { label: string; base64: string }) {
  const blobUrl = useMemo(() => {
    try {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  }, [base64]);

  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
      </div>
      {blobUrl ? (
        <Card className="overflow-hidden p-0">
          <iframe
            src={blobUrl + "#toolbar=0"}
            className="w-full h-[600px] border-0"
            title={label}
          />
        </Card>
      ) : (
        <Card size="sm">
          <CardContent>
            <span className="text-sm text-muted-foreground">
              Unable to render PDF.
            </span>
          </CardContent>
        </Card>
      )}
      <div className="flex items-center gap-2 mt-2">
        <DownloadButton
          label=".pdf"
          icon={<Download className="size-3" />}
          onClick={() => {
            const blob = base64ToBlob(base64, "application/pdf");
            downloadBlob(blob, `${label}.pdf`, "application/pdf");
          }}
        />
      </div>
    </div>
  );
}

function ImageOutput({ label, base64 }: { label: string; base64: string }) {
  const { mime, ext } = detectImageFormat(base64);
  const src = base64.startsWith("data:")
    ? base64
    : `data:${mime};base64,${base64}`;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
      </div>
      <Card className="overflow-hidden p-0">
        <img src={src} alt={label} className="w-full" />
      </Card>
      <div className="flex items-center gap-2 mt-2">
        <DownloadButton
          label={`Download .${ext}`}
          icon={<ImageIcon className="size-3" />}
          onClick={() => {
            const a = document.createElement("a");
            a.href = src;
            a.download = `${label}.${ext}`;
            a.click();
          }}
        />
      </div>
    </div>
  );
}

function TableOutput({
  label,
  rows,
}: {
  label: string;
  rows: Record<string, unknown>[];
}) {
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
      </div>
      <div className="rounded-lg border overflow-hidden">
        <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-muted/60 backdrop-blur-sm">
              <tr className="border-b">
                {columns.map((col) => (
                  <th
                    key={col}
                    className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap"
                  >
                    {col.replace(/_/g, " ")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr
                  key={i}
                  className="border-b last:border-0 hover:bg-muted/30 transition-colors"
                >
                  {columns.map((col) => (
                    <td
                      key={col}
                      className="px-3 py-2 align-top text-sm min-w-[120px] max-w-[300px]"
                    >
                      <div
                        className="output-cell"
                        tabIndex={0}
                        onFocus={(e) =>
                          e.currentTarget.classList.add("expanded")
                        }
                        onBlur={(e) =>
                          e.currentTarget.classList.remove("expanded")
                        }
                        dangerouslySetInnerHTML={{
                          __html: linkify(formatCellValue(row[col])),
                        }}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).tagName === "A") {
                            e.stopPropagation();
                          }
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="flex items-center gap-2 mt-2">
        <DownloadButton
          label=".csv"
          icon={<FileSpreadsheet className="size-3" />}
          onClick={() => {
            const csv = toCsv(rows, columns);
            downloadBlob(csv, `${label}.csv`, "text/csv");
          }}
        />
        <DownloadButton
          label=".xlsx"
          icon={<FileSpreadsheet className="size-3" />}
          onClick={() => {
            const ws = XLSX.utils.json_to_sheet(rows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
            XLSX.writeFile(wb, `${label}.xlsx`);
          }}
        />
        <DownloadButton
          label=".json"
          icon={<FileJson className="size-3" />}
          onClick={() =>
            downloadBlob(
              JSON.stringify(rows, null, 2),
              `${label}.json`,
              "application/json",
            )
          }
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timestamp helpers
// ---------------------------------------------------------------------------

/**
 * Parse a timestamp coming from the server. SQLite's `datetime('now')`
 * emits UTC timestamps in the shape "YYYY-MM-DD HH:MM:SS" without a timezone
 * suffix, which `new Date()` treats as local time on some browsers (leading
 * to ~2h offsets here in Europe). Normalize to ISO-with-Z so it is always
 * interpreted as UTC. Falls back to null when the string is empty/invalid.
 */
export function parseServerTimestamp(ts: string | null | undefined): number | null {
  if (!ts) return null;
  let iso = ts;
  // SQLite: "2026-04-09 12:34:56" -> "2026-04-09T12:34:56Z"
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(iso)) {
    iso = iso.replace(" ", "T");
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(iso)) {
    iso = `${iso}Z`;
  }
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function formatTime(ts: string): string {
  const ms = parseServerTimestamp(ts);
  const date = ms !== null ? new Date(ms) : new Date(ts);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
