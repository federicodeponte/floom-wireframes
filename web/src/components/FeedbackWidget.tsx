import { useState } from "react";
import { MessageSquare, Check } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// Dead-simple feedback widget. One textarea + Send. No category, no email.
// The backend still accepts (and stores) category + email, so we pass the
// constant `other` here to keep the schema stable and historical reports sane.
export function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || !message.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.submitFeedback({
        category: "other",
        message: message.trim(),
        page_url: window.location.href,
      });
      setSent(true);
      setMessage("");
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
      {/* Compact 40x40 circle button. No label text, less visual weight than
          the previous pill. */}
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
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <Textarea
                required
                autoFocus
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Tell us what's on your mind..."
                className="min-h-[120px]"
              />

              {error && (
                <div className="text-xs text-red-600" role="alert">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-end">
                <Button
                  type="submit"
                  disabled={submitting || !message.trim()}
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
