import { useState, useEffect, useMemo } from "react";
import { Download, Clock, Key, XCircle } from "lucide-react";
import { StatusDot } from "@/components/ui/StatusDot";
import { detectImageFormat } from "@/lib/detectImageFormat";
import * as XLSX from "xlsx";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";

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
  | "pdf"
  | "image";

export type ManifestOutput = {
  name: string;
  label: string;
  type: ManifestOutputType;
  description?: string;
};

export function OutputPanel({
  run,
  outputSchema = [],
}: {
  run: RunViewModel | null;
  outputSchema?: ManifestOutput[];
}) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!run || run.status !== "running") {
      setElapsed(0);
      return;
    }
    const start = parseServerTimestamp(run.started_at);
    if (start === null) {
      // started_at missing or unparseable: show 0 rather than a bogus value.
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
      <div className="flex flex-col items-center justify-center min-h-[260px] p-8">
        <div className="space-y-3 text-center">
          <StatusDot status="running" size="sm" />
          <p className="text-sm text-foreground font-medium">
            {run.status === "pending" ? "Queued..." : "Running..."}
          </p>
          {run.status === "running" && (
            <p className="text-xs text-muted-foreground">{elapsed}s elapsed</p>
          )}
          <div className="mt-4 space-y-2 w-48">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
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

  return <SuccessOutput run={run} outputSchema={outputSchema} />;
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

export function OutputBlock({
  name,
  value,
  manifestType,
}: {
  name: string;
  value: unknown;
  manifestType?: ManifestOutputType;
}) {
  // Manifest-declared types take priority over duck typing.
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
    return (
      <Card size="sm">
        <CardContent>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
            {name.replace(/_/g, " ")}
          </p>
          <p className="text-3xl sm:text-5xl font-bold text-foreground tabular-nums break-all">
            {value.toLocaleString()}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (typeof value === "string") {
    if (value.startsWith("JVBER") && value.length > 100) {
      return <PdfOutput label={name} base64={value} />;
    }
    return (
      <div>
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
          {name.replace(/_/g, " ")}
        </p>
        <div className="text-sm text-foreground whitespace-pre-wrap">{value}</div>
      </div>
    );
  }

  return <JsonOutput label={name} value={value} />;
}

function JsonOutput({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
        {label.replace(/_/g, " ")}
      </p>
      <pre className="text-xs text-muted-foreground bg-muted p-2 rounded overflow-x-auto max-h-[400px]">
        {JSON.stringify(value, null, 2)}
      </pre>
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

  function downloadPDF() {
    try {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${label}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
        <Button variant="ghost" size="sm" onClick={downloadPDF}>
          <Download className="size-3.5" />
          Download
        </Button>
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
    </div>
  );
}

function ImageOutput({ label, base64 }: { label: string; base64: string }) {
  const { mime, ext } = detectImageFormat(base64);
  const src = base64.startsWith("data:")
    ? base64
    : `data:${mime};base64,${base64}`;

  function downloadImage() {
    const a = document.createElement("a");
    a.href = src;
    a.download = `${label}.${ext}`;
    a.click();
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
        <Button variant="link" size="xs" onClick={downloadImage}>
          <Download className="size-3" />
          Download
        </Button>
      </div>
      <Card className="overflow-hidden p-0">
        <img src={src} alt={label} className="w-full" />
      </Card>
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

  function downloadCSV() {
    const header = columns.join(",");
    const body = rows
      .map((r) => columns.map((c) => JSON.stringify(r[c] ?? "")).join(","))
      .join("\n");
    const csv = `${header}\n${body}`;
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${label}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadXLSX() {
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    XLSX.writeFile(wb, `${label}.xlsx`);
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          {label.replace(/_/g, " ")}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="link" size="xs" onClick={downloadCSV}>
            <Download className="size-3" />
            CSV
          </Button>
          <Button variant="link" size="xs" onClick={downloadXLSX}>
            <Download className="size-3" />
            XLSX
          </Button>
        </div>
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
    </div>
  );
}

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
