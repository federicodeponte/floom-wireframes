import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AppSummary, SecretSummary } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Trash2 } from "lucide-react";

const GLOBAL_VALUE = "__global__";

export function Secrets() {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [scopeAppId, setScopeAppId] = useState<string>(GLOBAL_VALUE);
  const [err, setErr] = useState<string | null>(null);

  function load() {
    api
      .listSecrets()
      .then(setSecrets)
      .catch((e: Error) => setErr(e.message));
  }

  function loadApps() {
    api
      .listApps()
      .then(setApps)
      .catch(() => {
        /* non-fatal */
      });
  }

  useEffect(() => {
    load();
    loadApps();
  }, []);

  const appsById = Object.fromEntries(apps.map((a) => [a.id, a]));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const appId = scopeAppId === GLOBAL_VALUE ? null : scopeAppId;
      await api.setSecret(name.trim(), value, appId);
      setName("");
      setValue("");
      setScopeAppId(GLOBAL_VALUE);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleDelete(s: SecretSummary) {
    const scopeLabel = s.app_id
      ? `${s.name} (${appsById[s.app_id]?.name ?? s.app_id})`
      : `${s.name} (Global)`;
    if (!confirm(`Delete secret ${scopeLabel}?`)) return;
    try {
      await api.deleteSecret(s.name, s.app_id);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Secrets</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Stored as plain text in SQLite, injected as env vars when an app run
          needs them. Per-app secrets override globals with the same name.
        </p>
        <p className="text-xs text-muted-foreground mt-2">
          Tip: for Google/Slack/GitHub integrations, add an API key directly
          as a secret.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Add secret</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label>Name (UPPER_SNAKE_CASE)</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder="GEMINI_API_KEY"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>Value</Label>
              <Input
                type="password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="sk-..."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>Scope</Label>
              <Select
                value={scopeAppId}
                onValueChange={(val) => setScopeAppId(val as string)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="All apps (global)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={GLOBAL_VALUE}>
                    All apps (global)
                  </SelectItem>
                  {apps.map((app) => (
                    <SelectItem key={app.id} value={app.id}>
                      {app.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {err && <p className="text-xs text-destructive">{err}</p>}
            <Button type="submit" disabled={!name || !value}>
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-sm font-medium mb-2">
          Stored ({secrets.length})
        </h2>
        {secrets.length === 0 ? (
          <p className="text-xs text-muted-foreground">No secrets yet.</p>
        ) : (
          <div className="rounded-lg border border-border bg-card">
            {secrets.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="min-w-0">
                    <p className="font-mono text-xs">{s.name}</p>
                    <p className="text-[10px] text-muted-foreground">
                      added {new Date(s.created_at).toLocaleString()}
                    </p>
                  </div>
                  {s.app_id ? (
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      {appsById[s.app_id]?.name ?? s.app_id}
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      Global
                    </Badge>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleDelete(s)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
