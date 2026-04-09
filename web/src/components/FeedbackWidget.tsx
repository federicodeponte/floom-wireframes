import { useRef, useState } from "react";
import { MessageSquare, Check, Paperclip, X } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// Dead-simple feedback widget. Textarea + optional file/screenshot + Send.
// Accepts pasted images (Cmd+V), drag-and-drop files, or file picker.
export function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<Array<{ name: string; size: number; dataUrl: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function addFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    for (const file of arr) {
      if (file.size > 10 * 1024 * 1024) continue; // 10 MB max per file
      const reader = new FileReader();
      reader.onload = () => {
        setFiles((prev) => [...prev, { name: file.name, size: file.size, dataUrl: reader.result as string }]);
      };
      reader.readAsDataURL(file);
    }
  }

  function removeFile(idx: number) {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      addFiles(imageFiles);
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    if (e.dataTransfer?.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || (!message.trim() && files.length === 0)) return;
    setSubmitting(true);
    setError(null);
    try {
      // Build the message: text + file data URLs appended
      let fullMessage = message.trim();
      if (files.length > 0) {
        fullMessage += "\n\n---attachments---\n";
        for (const f of files) {
          fullMessage += `[${f.name} (${formatBytes(f.size)})]\n${f.dataUrl}\n\n`;
        }
      }
      await api.submitFeedback({
        category: "other",
        message: fullMessage,
        page_url: window.location.href,
      });
      setSent(true);
      setMessage("");
      setFiles([]);
      setTimeout(() => {
        setOpen(false);
        setSent(false);
      }, 1500);
    } catch (err) {
      setError((err as Error).message || "Failed to send feedback");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 inline-flex items-center justify-center size-9 sm:size-10 rounded-full bg-foreground text-background shadow-lg hover:opacity-90 transition-opacity"
        aria-label="Send feedback"
        title="Send feedback"
      >
        <MessageSquare className="size-4" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send feedback</DialogTitle>
          </DialogHeader>

          {sent ? (
            <div className="flex flex-col items-center gap-3 py-6">
              <div className="flex items-center justify-center size-12 rounded-full bg-emerald-100">
                <Check className="size-6 text-emerald-600" />
              </div>
              <p className="text-sm font-medium">Thanks for your feedback</p>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              onDrop={handleDrop}
              onDragOver={(e) => e.preventDefault()}
              className="flex flex-col gap-3"
            >
              <Textarea
                autoFocus
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onPaste={handlePaste}
                placeholder="Paste anything: text, screenshots, ideas..."
                className="min-h-[120px]"
              />

              <p className="text-[11px] text-muted-foreground">
                Paste screenshots (Cmd+V), drag files, or{" "}
                <button
                  type="button"
                  className="underline hover:text-foreground"
                  onClick={() => fileInputRef.current?.click()}
                >
                  browse
                </button>
              </p>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.txt,.md,.json,.csv"
                className="hidden"
                onChange={(e) => e.target.files && addFiles(e.target.files)}
              />

              {files.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {files.map((f, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-1.5 text-xs bg-muted rounded-md px-2 py-1"
                    >
                      <Paperclip className="size-3 text-muted-foreground" />
                      <span className="truncate max-w-[120px]">{f.name}</span>
                      <span className="text-muted-foreground">{formatBytes(f.size)}</span>
                      <button
                        type="button"
                        onClick={() => removeFile(i)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {error && (
                <div className="text-xs text-red-600" role="alert">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-end">
                <Button
                  type="submit"
                  disabled={submitting || (!message.trim() && files.length === 0)}
                  className="bg-[#059669] text-white hover:bg-[#047857]"
                >
                  {submitting ? "Sending..." : "Send"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}
