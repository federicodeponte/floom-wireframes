import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { api } from "@/lib/api";
import type { AppSummary } from "@/lib/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusDot } from "@/components/ui/StatusDot";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

export function Dashboard() {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  // Poll the app list every 5s so lifecycle changes (deploying -> active,
  // failed, etc.) reflect without a manual refresh. The initial load shows
  // the "Loading..." placeholder; subsequent polls silently update in place.
  useEffect(() => {
    let alive = true;
    const fetchApps = (isInitial: boolean) => {
      api
        .listApps()
        .then((data) => {
          if (!alive) return;
          setApps(data);
          if (isInitial) setErr(null);
        })
        .catch((e: Error) => {
          if (!alive) return;
          // Only surface errors on the initial load; a transient polling
          // failure should not blow away the already-rendered list.
          if (isInitial) setErr(e.message);
        });
    };
    fetchApps(true);
    const interval = setInterval(() => fetchApps(false), 5000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, []);

  const filteredApps = useMemo(() => {
    if (apps === null) return null;
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter((app) => {
      const name = app.name?.toLowerCase() ?? "";
      const description = app.description?.toLowerCase() ?? "";
      return name.includes(q) || description.includes(q);
    });
  }, [apps, query]);

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load apps: {err}
      </div>
    );
  }

  if (apps === null || filteredApps === null) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  if (apps.length === 0) {
    return <EmptyState />;
  }

  return (
    <div>
      <div className="flex items-baseline justify-between mb-4">
        <h1 className="text-2xl font-semibold tracking-tight">Apps</h1>
        <p className="text-sm text-muted-foreground">
          {query.trim()
            ? `${filteredApps.length} of ${apps.length}`
            : `${apps.length} deployed`}
        </p>
      </div>
      <div className="mb-6 relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search apps by name or description..."
          aria-label="Search apps"
          className="pl-9"
        />
      </div>
      {filteredApps.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            No apps match &ldquo;{query}&rdquo;.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredApps.map((app) => (
            <a key={app.id} href={`#/apps/${app.id}`} className="block group">
              <Card className="h-full transition-colors group-hover:ring-foreground/20">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <StatusDot
                      status={
                        app.status === "active"
                          ? "success"
                          : app.status === "failed"
                            ? "error"
                            : "running"
                      }
                      size="sm"
                    />
                    {app.name}
                  </CardTitle>
                  <CardDescription className="line-clamp-2">
                    {app.description}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Object.keys(app.manifest.actions).map((name) => (
                      <Badge key={name} variant="outline" className="text-[10px]">
                        {name}
                      </Badge>
                    ))}
                    {app.manifest.secrets_needed.length > 0 && (
                      <Badge variant="ghost" className="text-[10px]">
                        {app.manifest.secrets_needed.length} secret
                        {app.manifest.secrets_needed.length > 1 ? "s" : ""}
                      </Badge>
                    )}
                  </div>
                </CardContent>
              </Card>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="max-w-2xl mx-auto mt-16 text-center">
      <h1 className="text-2xl font-semibold tracking-tight mb-2">
        No apps yet
      </h1>
      <p className="text-sm text-muted-foreground mb-8">
        Deploy your first Python app via the API. Floom Docker builds a
        container per app and exposes it as a form and a JSON endpoint.
      </p>
      <div className="text-left rounded-xl border border-border bg-card p-4">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
          Deploy a one-file app
        </p>
        <pre className="text-xs overflow-x-auto">
{`curl -X POST http://localhost:3000/api/apps \\
  -H "Content-Type: application/json" \\
  -d '{
    "code": "def run(name: str):\\n    return {\\"greeting\\": f\\"Hello, {name}!\\"}",
    "manifest": {
      "name": "Hello",
      "description": "Greet someone",
      "inputs": [
        {"name": "name", "type": "text", "label": "Your name", "required": true}
      ],
      "outputs": [
        {"name": "greeting", "type": "text", "label": "Greeting"}
      ],
      "manifest_version": "1.0"
    }
  }'`}
        </pre>
      </div>
      <p className="mt-6 text-xs text-muted-foreground">
        For multi-file apps, POST a zip with <code>app.py</code> at the root.
        Use <code>manifest_version: "2.0"</code> and an <code>actions</code>{" "}
        object for multi-action apps.
      </p>
    </div>
  );
}
