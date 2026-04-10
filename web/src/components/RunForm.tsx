import { useState, useRef } from "react";
import { Play, Loader2, X, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

export type ManifestInput = {
  name: string;
  label: string;
  type: "text" | "textarea" | "url" | "file" | "number" | "enum" | "boolean" | "date";
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: string[];
  accept?: string;
  parse_to?: "json" | "text";
  min?: number;
  max?: number;
  placeholder?: string;
};

// Auto-generated form for a single action's inputs. Unlike the cloud Floom
// version, this one is self-contained: file inputs are base64-encoded in the
// browser and shipped as part of the values payload (no separate upload).
export function RunForm({
  inputs,
  onSubmit,
  isRunning = false,
  submitLabel = "Run Now",
  submitClassName,
}: {
  inputs: ManifestInput[];
  onSubmit: (values: Record<string, unknown>) => void | Promise<void>;
  isRunning?: boolean;
  submitLabel?: string;
  submitClassName?: string;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const initial: Record<string, unknown> = {};
    for (const input of inputs) {
      if (input.type === "boolean") {
        initial[input.name] = (input.default as boolean) ?? false;
      }
      if (input.default !== undefined && input.type !== "boolean") {
        initial[input.name] = input.default;
      }
    }
    return initial;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [fileStates, setFileStates] = useState<
    Record<string, "idle" | "reading" | "ready" | "error">
  >({});
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [fileSizes, setFileSizes] = useState<Record<string, number>>({});

  function validate(): boolean {
    const newErrors: Record<string, string> = {};
    for (const input of inputs) {
      const value = values[input.name];
      const isRequired = input.required !== false;
      if (isRequired && input.type !== "boolean") {
        if (value === undefined || value === null || value === "") {
          newErrors[input.name] = "Required";
        }
      }
      if (input.type === "url" && value) {
        let urlStr = (value as string).trim();
        if (urlStr && !urlStr.match(/^https?:\/\//i)) {
          urlStr = "https://" + urlStr;
        }
        try {
          new URL(urlStr);
        } catch {
          newErrors[input.name] = "Must be a valid URL";
        }
      }
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Auto-prepend https:// to URL inputs missing a protocol
    const normalized = { ...values };
    for (const input of inputs) {
      if (input.type === "url") {
        const v = normalized[input.name];
        if (typeof v === "string" && v.trim() && !v.match(/^https?:\/\//i)) {
          normalized[input.name] = "https://" + v.trim();
        }
      }
    }
    setValues(normalized);
    if (!validate()) return;
    setRunning(true);
    try {
      await onSubmit(normalized);
    } finally {
      setRunning(false);
    }
  }

  async function handleFileRead(input: ManifestInput, file: File) {
    setFileStates((p) => ({ ...p, [input.name]: "reading" }));
    setFileNames((p) => ({ ...p, [input.name]: file.name }));
    setFileSizes((p) => ({ ...p, [input.name]: file.size }));
    try {
      const buffer = await file.arrayBuffer();
      // Convert to base64 in manageable chunks to avoid call stack overflow.
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(
          null,
          Array.from(bytes.subarray(i, i + chunk)),
        );
      }
      const base64 = btoa(binary);
      setValues((p) => ({
        ...p,
        [input.name]: {
          filename: file.name,
          content_type: file.type || "application/octet-stream",
          base64,
        },
      }));
      setFileStates((p) => ({ ...p, [input.name]: "ready" }));
    } catch {
      setFileStates((p) => ({ ...p, [input.name]: "error" }));
    }
  }

  if (inputs.length === 0) {
    return (
      <div className="p-6 flex flex-col items-center justify-center min-h-[160px] text-muted-foreground">
        <p className="text-sm">No inputs required.</p>
        <Button
          onClick={() => onSubmit({})}
          disabled={running || isRunning}
          className={cn("mt-4", submitClassName)}
        >
          {running || isRunning ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Play className="size-4" />
          )}
          {running || isRunning ? "Running..." : submitLabel}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="p-4 space-y-4">
      {inputs.map((input) => (
        <div key={input.name} className="space-y-1.5">
          <Label>
            {input.label}
            {input.required !== false && (
              <span className="text-destructive ml-1">*</span>
            )}
          </Label>
          {input.description && (
            <p className="text-xs text-muted-foreground">{input.description}</p>
          )}

          {input.type === "text" && (
            <Input
              type="text"
              value={(values[input.name] as string) ?? ""}
              placeholder={input.placeholder}
              onChange={(e) =>
                setValues((p) => ({ ...p, [input.name]: e.target.value }))
              }
              aria-invalid={!!errors[input.name]}
            />
          )}

          {input.type === "textarea" && (
            <div className="relative">
              <Textarea
                value={(values[input.name] as string) ?? ""}
                placeholder={input.placeholder}
                onChange={(e) =>
                  setValues((p) => ({ ...p, [input.name]: e.target.value }))
                }
                rows={4}
                aria-invalid={!!errors[input.name]}
                className="resize-y min-h-[96px] max-h-[288px]"
              />
              <span className="absolute bottom-2 right-2 text-xs text-muted-foreground pointer-events-none tabular-nums">
                {((values[input.name] as string) ?? "").length.toLocaleString()}
              </span>
            </div>
          )}

          {input.type === "url" && (
            <Input
              type="text"
              value={(values[input.name] as string) ?? ""}
              onChange={(e) =>
                setValues((p) => ({ ...p, [input.name]: e.target.value }))
              }
              placeholder={input.placeholder || "example.com"}
              aria-invalid={!!errors[input.name]}
            />
          )}

          {input.type === "number" && (
            <Input
              type="number"
              value={
                (values[input.name] as number) ??
                (input.default as number) ??
                ""
              }
              onChange={(e) =>
                setValues((p) => ({
                  ...p,
                  [input.name]:
                    e.target.value === "" ? undefined : parseFloat(e.target.value),
                }))
              }
              step="any"
              min={input.min}
              max={input.max}
              aria-invalid={!!errors[input.name]}
              className="w-32"
            />
          )}

          {input.type === "enum" && (
            <Select
              value={
                (values[input.name] as string) ??
                (input.default as string) ??
                ""
              }
              onValueChange={(val) =>
                setValues((p) => ({ ...p, [input.name]: val }))
              }
            >
              <SelectTrigger
                aria-invalid={!!errors[input.name]}
                className="w-full"
              >
                <SelectValue placeholder="Select..." />
              </SelectTrigger>
              <SelectContent>
                {input.options?.map((opt) => (
                  <SelectItem key={opt} value={opt}>
                    {opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {input.type === "boolean" && (
            <Switch
              checked={
                (values[input.name] as boolean) ??
                (input.default as boolean) ??
                false
              }
              onCheckedChange={(checked) =>
                setValues((p) => ({ ...p, [input.name]: checked }))
              }
            />
          )}

          {input.type === "date" && (
            <Input
              type="date"
              value={
                (values[input.name] as string) ??
                (input.default as string) ??
                ""
              }
              onChange={(e) =>
                setValues((p) => ({ ...p, [input.name]: e.target.value }))
              }
              className="w-48"
            />
          )}

          {input.type === "file" && (
            <FileDropzone
              input={input}
              state={fileStates[input.name] ?? "idle"}
              fileName={fileNames[input.name]}
              fileSize={fileSizes[input.name]}
              onFile={(file) => handleFileRead(input, file)}
              onClear={() => {
                setValues((p) => ({ ...p, [input.name]: undefined }));
                setFileStates((p) => ({ ...p, [input.name]: "idle" }));
                setFileNames((p) => ({ ...p, [input.name]: "" }));
                setFileSizes((p) => {
                  const next = { ...p };
                  delete next[input.name];
                  return next;
                });
              }}
            />
          )}

          {errors[input.name] && (
            <p className="text-xs text-destructive">{errors[input.name]}</p>
          )}
        </div>
      ))}

      <Button
        type="submit"
        disabled={running || isRunning}
        className={cn("w-full", submitClassName)}
      >
        {running || isRunning ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Play className="size-4" />
        )}
        {running || isRunning ? "Running..." : submitLabel}
      </Button>
    </form>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FileDropzone({
  input,
  state,
  fileName,
  fileSize,
  onFile,
  onClear,
}: {
  input: ManifestInput;
  state: "idle" | "reading" | "ready" | "error";
  fileName?: string;
  fileSize?: number;
  onFile: (file: File) => void;
  onClear: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div className="space-y-1.5">
      <div
        className={cn(
          "rounded-lg border-2 border-dashed p-4 text-center cursor-pointer transition-colors",
          dragging && state === "idle" && "border-ring bg-ring/5",
          !dragging && state === "idle" && "border-border hover:border-ring",
          state === "ready" && "border-emerald-400 bg-emerald-50 dark:bg-emerald-950/20",
          state === "error" && "border-destructive bg-destructive/5",
          state === "reading" && "border-ring bg-ring/5",
        )}
        onClick={() => (state === "idle" || state === "error") && ref.current?.click()}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file) onFile(file);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
      >
        <input
          ref={ref}
          type="file"
          className="hidden"
          accept={input.accept}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
          }}
        />
        {state === "idle" && (
          <div className="flex flex-col items-center gap-1.5">
            <Upload className="size-5 text-muted-foreground/60" />
            <p className="text-sm text-muted-foreground">
              Drop file here or click to upload
            </p>
            {input.accept && (
              <span className="text-xs text-muted-foreground/60">
                Accepts: {input.accept}
              </span>
            )}
          </div>
        )}
        {state === "reading" && (
          <div className="flex items-center justify-center gap-2">
            <Loader2 className="size-4 animate-spin text-primary" />
            <p className="text-sm text-primary">Reading file...</p>
          </div>
        )}
        {state === "ready" && (
          <div className="flex items-center justify-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
            <span>
              {fileName}
              {fileSize !== undefined && (
                <span className="text-xs ml-1 text-emerald-600/60 dark:text-emerald-400/60">
                  ({formatFileSize(fileSize)})
                </span>
              )}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
            >
              <X className="size-3" />
            </Button>
          </div>
        )}
        {state === "error" && (
          <p className="text-sm text-destructive">Read failed, click to try again</p>
        )}
      </div>
      {input.parse_to && (
        <p className="text-xs text-muted-foreground/70">
          File will be converted to {input.parse_to === "json" ? "structured JSON" : "plain text"} before processing
        </p>
      )}
    </div>
  );
}
