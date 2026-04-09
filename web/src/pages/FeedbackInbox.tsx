import { useEffect, useState } from "react";
import { Trash2, Mail, MessageSquare, HelpCircle, Bug, Lightbulb } from "lucide-react";
import { api } from "@/lib/api";
import type { FeedbackEntry } from "@/lib/types";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  bug: <Bug className="size-4" />,
  feature: <Lightbulb className="size-4" />,
  question: <HelpCircle className="size-4" />,
  other: <MessageSquare className="size-4" />,
};

export function FeedbackInbox() {
  const [entries, setEntries] = useState<FeedbackEntry[] | null>(null);
  const [filter, setFilter] = useState<"all" | "new" | "read" | "resolved">("all");
  const [expanded, setExpanded] = useState<string | null>(null);

  async function load() {
    try {
      const data = await api.listFeedback(filter === "all" ? undefined : filter);
      setEntries(data);
    } catch {
      setEntries([]);
    }
  }

  useEffect(() => {
    load();
  }, [filter]);

  async function updateStatus(id: string, status: "read" | "resolved") {
    await api.updateFeedbackStatus(id, status);
    await load();
  }

  async function remove(id: string) {
    if (!confirm("Delete this feedback?")) return;
    await api.deleteFeedback(id);
    await load();
  }

  if (entries === null) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  return (
    <div>
      <div className="flex items-baseline justify-between mb-4">
        <h1 className="text-2xl font-semibold tracking-tight">Feedback inbox</h1>
        <p className="text-sm text-muted-foreground">{entries.length} entries</p>
      </div>

      <div className="flex items-center gap-2 mb-4">
        {(["all", "new", "read", "resolved"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`text-sm px-3 py-1 rounded-full transition-colors ${
              filter === f ? "bg-foreground text-background" : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
            }`}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {entries.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">No feedback yet</CardContent></Card>
      ) : (
        <div className="flex flex-col gap-3">
          {entries.map((e) => (
            <Card key={e.id} className="overflow-hidden">
              <CardContent className="p-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <div className="mt-0.5 text-muted-foreground shrink-0">{CATEGORY_ICONS[e.category]}</div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <Badge variant={e.status === "new" ? "default" : "outline"}>
                          {e.status}
                        </Badge>
                        <span className="text-xs text-muted-foreground capitalize">{e.category}</span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(e.created_at.replace(" ", "T") + "Z").toLocaleString()}
                        </span>
                      </div>
                      <p className={`text-sm ${expanded === e.id ? "" : "line-clamp-2"}`}>{e.message}</p>
                      {expanded === e.id && (
                        <div className="mt-3 space-y-1 text-xs text-muted-foreground break-all">
                          {e.email && (
                            <div className="flex items-center gap-1.5">
                              <Mail className="size-3 shrink-0" />
                              <span>{e.email}</span>
                            </div>
                          )}
                          {e.page_url && <div>Page: {e.page_url}</div>}
                          {e.user_agent && <div>UA: {e.user_agent}</div>}
                        </div>
                      )}
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:text-foreground mt-2"
                        onClick={() => setExpanded(expanded === e.id ? null : e.id)}
                      >
                        {expanded === e.id ? "Collapse" : "Details"}
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 self-end sm:self-start">
                    {e.status !== "read" && e.status !== "resolved" && (
                      <Button variant="ghost" size="sm" onClick={() => updateStatus(e.id, "read")}>
                        Mark read
                      </Button>
                    )}
                    {e.status !== "resolved" && (
                      <Button variant="ghost" size="sm" onClick={() => updateStatus(e.id, "resolved")}>
                        Resolve
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" onClick={() => remove(e.id)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
