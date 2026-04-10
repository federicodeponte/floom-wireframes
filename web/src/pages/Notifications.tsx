import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Trash2, Plus, Send, Bell } from "lucide-react";

const ALL_EVENTS = [
  { key: "run_failure", label: "Run failure", description: "Any run ends with error or timeout" },
  { key: "schedule_complete", label: "Schedule complete", description: "A scheduled run finishes" },
  { key: "workflow_paused", label: "Workflow paused", description: "A workflow pauses for approval" },
] as const;

interface Webhook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  created_at: string;
}

export function Notifications() {
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [url, setUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<Set<string>>(
    new Set(["run_failure"]),
  );
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  function load() {
    api
      .listNotifications()
      .then(setWebhooks)
      .catch((e: Error) => setError(e.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate() {
    if (!url.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createNotification({ url: url.trim(), events: Array.from(selectedEvents) });
      setUrl("");
      setSelectedEvents(new Set(["run_failure"]));
      setShowForm(false);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await api.deleteNotification(id);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleToggle(id: string, enabled: boolean) {
    try {
      await api.toggleNotification(id, enabled);
      setWebhooks((prev) =>
        prev.map((w) => (w.id === id ? { ...w, enabled } : w)),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleTest(id: string) {
    setTestingId(id);
    setTestResult(null);
    try {
      const res = await api.testNotification(id);
      setTestResult(res.ok ? `Sent (HTTP ${res.status})` : `Failed: ${res.error}`);
    } catch (e) {
      setTestResult(`Error: ${(e as Error).message}`);
    } finally {
      setTestingId(null);
    }
  }

  function toggleEvent(event: string) {
    setSelectedEvents((prev) => {
      const next = new Set(prev);
      if (next.has(event)) {
        next.delete(event);
      } else {
        next.add(event);
      }
      return next;
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
          <Bell className="size-5" />
          Notifications
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Configure webhook URLs to get notified when events happen in this
          workspace.
        </p>
      </div>

      {error && (
        <div className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
          {error}
        </div>
      )}

      {/* Existing webhooks */}
      {webhooks.length > 0 && (
        <div className="space-y-3">
          {webhooks.map((wh) => (
            <Card key={wh.id}>
              <CardContent className="py-4 px-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-mono truncate">{wh.url}</p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {wh.events.map((e) => (
                        <Badge key={e} variant="outline" className="text-[11px]">
                          {e}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2"
                      disabled={testingId === wh.id}
                      onClick={() => handleTest(wh.id)}
                      title="Send test"
                    >
                      <Send className="size-3.5" />
                    </Button>
                    <Switch
                      checked={wh.enabled}
                      onCheckedChange={(v) => handleToggle(wh.id, v)}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-destructive hover:text-destructive"
                      onClick={() => handleDelete(wh.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {testResult && (
        <p className="text-sm text-muted-foreground">{testResult}</p>
      )}

      {/* Add form */}
      {showForm ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Add webhook
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="text-xs">Webhook URL</Label>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
                className="mt-1"
              />
            </div>
            <div>
              <Label className="text-xs mb-2 block">Events</Label>
              <div className="space-y-2">
                {ALL_EVENTS.map((ev) => (
                  <label
                    key={ev.key}
                    className="flex items-start gap-2.5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 rounded border-border"
                      checked={selectedEvents.has(ev.key)}
                      onChange={() => toggleEvent(ev.key)}
                    />
                    <div>
                      <span className="text-sm font-medium">{ev.label}</span>
                      <p className="text-xs text-muted-foreground">
                        {ev.description}
                      </p>
                    </div>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!url.trim() || selectedEvents.size === 0 || saving}
                onClick={handleCreate}
              >
                {saving ? "Saving..." : "Save webhook"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={() => setShowForm(true)}
        >
          <Plus className="size-3.5" />
          Add webhook
        </Button>
      )}

      {/* Info */}
      <div className="text-xs text-muted-foreground space-y-1 pt-2">
        <p>
          Webhooks receive a POST with JSON body containing{" "}
          <code className="bg-muted px-1 py-0.5 rounded">event</code>,{" "}
          <code className="bg-muted px-1 py-0.5 rounded">timestamp</code>, and
          event-specific fields.
        </p>
        <p>Compatible with Slack incoming webhooks, Discord webhooks, Zapier, and custom endpoints.</p>
      </div>
    </div>
  );
}
