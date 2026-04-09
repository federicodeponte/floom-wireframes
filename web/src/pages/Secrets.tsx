import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { SecretSummary } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Trash2 } from "lucide-react";

export function Secrets() {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [err, setErr] = useState<string | null>(null);

  function load() {
    api
      .listSecrets()
      .then(setSecrets)
      .catch((e: Error) => setErr(e.message));
  }

  useEffect(load, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      await api.setSecret(name.trim(), value);
      setName("");
      setValue("");
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleDelete(n: string) {
    if (!confirm(`Delete secret ${n}?`)) return;
    try {
      await api.deleteSecret(n);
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
          Stored as plain text in SQLite, injected as env vars when an app
          run needs them.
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
            {err && (
              <p className="text-xs text-destructive">{err}</p>
            )}
            <Button type="submit" disabled={!name || !value}>
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-sm font-medium mb-2">Stored ({secrets.length})</h2>
        {secrets.length === 0 ? (
          <p className="text-xs text-muted-foreground">No secrets yet.</p>
        ) : (
          <div className="rounded-lg border border-border bg-card">
            {secrets.map((s) => (
              <div
                key={s.name}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0"
              >
                <div>
                  <p className="font-mono text-xs">{s.name}</p>
                  <p className="text-[10px] text-muted-foreground">
                    added {new Date(s.created_at).toLocaleString()}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleDelete(s.name)}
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
