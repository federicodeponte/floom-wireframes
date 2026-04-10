import { useEffect, useRef, useState } from "react";
import { MessageSquare, Paperclip, X, Send } from "lucide-react";
import { api } from "@/lib/api";

const STORAGE_KEY = "floom_feedback_thread";

type ThreadMessage = {
  role: "user" | "system";
  text: string;
  files?: Array<{ name: string; size: number }>;
  timestamp: string;
};

function loadThread(): ThreadMessage[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as ThreadMessage[];
  } catch {
    return [];
  }
}

function saveThread(thread: ThreadMessage[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(thread));
  } catch {
    // quota exceeded, ignore
  }
}

function autoResponse(text: string): string {
  const lower = text.toLowerCase();
  if (/\b(bug|error|broken|crash|fail|wrong)\b/.test(lower)) {
    return "Got it. Filing this as a bug report. We'll investigate.";
  }
  if (/\b(feature|want|wish|add|please|could you|would be nice)\b/.test(lower)) {
    return "Great idea. Added to our backlog.";
  }
  if (/[?]|\b(how|why|what|where|when)\b/.test(lower)) {
    return "Looking into this. We'll get back to you shortly.";
  }
  return "Received. We'll review and follow up.";
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function timeLabel(ts: string): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString();
}

export function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<Array<{ name: string; size: number; dataUrl: string }>>([]);
  const [thread, setThread] = useState<ThreadMessage[]>(loadThread);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Scroll to bottom whenever thread changes or panel opens
  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, thread]);

  // Focus textarea when panel opens
  useEffect(() => {
    if (open && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [open]);

  function addFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    for (const file of arr) {
      if (file.size > 10 * 1024 * 1024) continue;
      const reader = new FileReader();
      reader.onload = () => {
        setFiles((prev) => [
          ...prev,
          { name: file.name, size: file.size, dataUrl: reader.result as string },
        ]);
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

  async function handleSend() {
    const text = message.trim();
    if (sending || (!text && files.length === 0)) return;
    setSending(true);

    const now = new Date().toISOString();
    const userMsg: ThreadMessage = {
      role: "user",
      text: text || "(attachment)",
      files: files.map((f) => ({ name: f.name, size: f.size })),
      timestamp: now,
    };

    // Build full message for API
    let fullMessage = text;
    if (files.length > 0) {
      fullMessage += "\n\n---attachments---\n";
      for (const f of files) {
        fullMessage += `[${f.name} (${formatBytes(f.size)})]\n${f.dataUrl}\n\n`;
      }
    }

    // Optimistically add user message
    const updatedThread = [...thread, userMsg];
    setThread(updatedThread);
    setMessage("");
    setFiles([]);

    try {
      await api.submitFeedback({
        category: "other",
        message: fullMessage,
        page_url: window.location.href,
      });
    } catch {
      // still show in thread
    }

    // Auto-response
    const sysMsg: ThreadMessage = {
      role: "system",
      text: autoResponse(text),
      timestamp: new Date().toISOString(),
    };
    const finalThread = [...updatedThread, sysMsg];
    setThread(finalThread);
    saveThread(finalThread);
    setSending(false);
  }

  return (
    <>
      {/* Floating button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 inline-flex items-center justify-center size-9 sm:size-10 rounded-full bg-foreground text-background shadow-lg hover:opacity-90 transition-opacity"
        aria-label="Send feedback"
        title="Send feedback"
      >
        {open ? <X className="size-4" /> : <MessageSquare className="size-4" />}
      </button>

      {/* Panel */}
      <div
        className={`fixed bottom-16 right-4 sm:bottom-[72px] sm:right-6 z-50 w-[320px] bg-card border border-border rounded-xl shadow-xl flex flex-col overflow-hidden transition-all duration-200 ease-out ${
          open
            ? "opacity-100 translate-y-0 pointer-events-auto"
            : "opacity-0 translate-y-4 pointer-events-none"
        }`}
        style={{ height: "400px" }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
          <span className="text-sm font-semibold text-foreground">
            Feedback
          </span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Thread */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-3"
        >
          {thread.length === 0 && (
            <p className="text-xs text-muted-foreground text-center mt-8">
              Share feedback, report bugs, or request features.
            </p>
          )}
          {thread.map((msg, i) => (
            <div
              key={i}
              className={`flex flex-col gap-0.5 ${
                msg.role === "user" ? "items-end" : "items-start"
              }`}
            >
              <div
                className={`max-w-[85%] rounded-lg px-3 py-2 text-xs whitespace-pre-wrap break-words ${
                  msg.role === "user"
                    ? "bg-foreground text-background"
                    : "bg-muted text-foreground"
                }`}
              >
                {msg.text}
                {msg.files && msg.files.length > 0 && (
                  <div className="mt-1 flex flex-col gap-0.5">
                    {msg.files.map((f, fi) => (
                      <span
                        key={fi}
                        className="inline-flex items-center gap-1 opacity-70"
                      >
                        <Paperclip className="size-2.5" />
                        {f.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <span
                className={`text-[10px] text-muted-foreground ${
                  msg.role === "user" ? "text-right" : ""
                }`}
              >
                {msg.role === "system" ? "Floom" : "You"} &middot;{" "}
                {timeLabel(msg.timestamp)}
              </span>
            </div>
          ))}
        </div>

        {/* Input area */}
        <div className="border-t border-border px-3 py-2 shrink-0">
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {files.map((f, i) => (
                <div
                  key={i}
                  className="flex items-center gap-1 text-[10px] bg-muted rounded px-1.5 py-0.5"
                >
                  <Paperclip className="size-2.5 text-muted-foreground" />
                  <span className="truncate max-w-[80px]">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => removeFile(i)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-1.5">
            <textarea
              ref={textareaRef}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Paste anything..."
              rows={1}
              className="flex-1 resize-none rounded border border-border bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-foreground/20 max-h-[80px]"
              style={{ minHeight: "32px" }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center h-8 w-8 rounded border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
              title="Attach file"
            >
              <Paperclip className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={handleSend}
              disabled={sending || (!message.trim() && files.length === 0)}
              className="inline-flex items-center justify-center h-8 w-8 rounded bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-40 shrink-0"
              title="Send"
            >
              <Send className="size-3.5" />
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.pdf,.txt,.md,.json,.csv"
            className="hidden"
            onChange={(e) => e.target.files && addFiles(e.target.files)}
          />
        </div>
      </div>
    </>
  );
}
