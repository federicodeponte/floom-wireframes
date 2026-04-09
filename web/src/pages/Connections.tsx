import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { OAuthProvider, OAuthConnection } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ExternalLink, Trash2, Check, X } from "lucide-react";

export function Connections() {
  const [providers, setProviders] = useState<OAuthProvider[]>([]);
  const [connections, setConnections] = useState<OAuthConnection[]>([]);
  const [configuring, setConfiguring] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  function loadProviders() {
    api
      .listProviders()
      .then(setProviders)
      .catch((e: Error) => setErr(e.message));
  }

  function loadConnections() {
    api
      .listConnections()
      .then(setConnections)
      .catch((e: Error) => setErr(e.message));
  }

  useEffect(() => {
    loadProviders();
    loadConnections();

    // Check URL params for success/error from OAuth callback.
    const hash = window.location.hash;
    const params = new URLSearchParams(hash.split("?")[1] || "");
    if (params.get("connected")) {
      setSuccessMsg(`Connected to ${params.get("connected")}`);
      // Clean the URL.
      window.location.hash = "#/connections";
    }
    if (params.get("error")) {
      setErr(`OAuth error: ${params.get("error")}`);
      window.location.hash = "#/connections";
    }
  }, []);

  async function handleConfigure(providerId: string) {
    setErr(null);
    try {
      await api.configureProvider(providerId, clientId.trim(), clientSecret.trim());
      setConfiguring(null);
      setClientId("");
      setClientSecret("");
      loadProviders();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleConnect(slug: string) {
    setErr(null);
    try {
      const { redirect_url } = await api.initiateOAuth(slug);
      window.location.href = redirect_url;
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function handleDisconnect(id: string) {
    if (!confirm("Disconnect this account? Apps will lose access to this token."))
      return;
    try {
      await api.deleteConnection(id);
      loadConnections();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  // Group connections by provider slug.
  const connectionsByProvider = new Map<string, OAuthConnection[]>();
  for (const conn of connections) {
    const list = connectionsByProvider.get(conn.provider_slug) || [];
    list.push(conn);
    connectionsByProvider.set(conn.provider_slug, list);
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Connections</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Connect external services via OAuth. Tokens are auto-injected as env
          vars (e.g. GOOGLE_ACCESS_TOKEN) when apps run.
        </p>
      </div>

      {err && (
        <div className="rounded-md border border-destructive/50 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {err}
          <button
            type="button"
            onClick={() => setErr(null)}
            className="ml-2 underline"
          >
            dismiss
          </button>
        </div>
      )}

      {successMsg && (
        <div className="rounded-md border border-green-500/30 bg-green-500/5 px-4 py-3 text-sm text-green-700">
          {successMsg}
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="ml-2 underline"
          >
            dismiss
          </button>
        </div>
      )}

      {/* Provider cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {providers.map((p) => {
          const conns = connectionsByProvider.get(p.slug) || [];
          const isExpanded = configuring === p.id;

          return (
            <Card key={p.id} className="relative">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-2.5">
                  <span className="text-lg font-semibold w-8 text-center shrink-0">
                    {p.icon}
                  </span>
                  <CardTitle className="text-base">{p.name}</CardTitle>
                  {p.configured ? (
                    <Badge
                      variant="outline"
                      className="ml-auto text-[10px] border-green-500/40 text-green-700"
                    >
                      <Check className="size-2.5 mr-0.5" />
                      configured
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="ml-auto text-[10px] text-muted-foreground"
                    >
                      <X className="size-2.5 mr-0.5" />
                      not configured
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {/* Connected accounts */}
                {conns.length > 0 && (
                  <div className="space-y-1.5">
                    {conns.map((conn) => (
                      <div
                        key={conn.id}
                        className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium truncate">
                            {conn.account_label || "Connected account"}
                          </p>
                          <p className="text-muted-foreground">
                            {new Date(conn.created_at).toLocaleDateString()}
                            {conn.expires_at &&
                              new Date(conn.expires_at) <= new Date() && (
                                <span className="ml-1.5 text-destructive font-medium">
                                  expired
                                </span>
                              )}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleDisconnect(conn.id)}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Connect button */}
                {p.configured && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full text-xs"
                    onClick={() => handleConnect(p.slug)}
                  >
                    <ExternalLink className="size-3 mr-1.5" />
                    Connect {p.name}
                  </Button>
                )}

                {/* Configure / edit credentials */}
                {!isExpanded && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full text-xs text-muted-foreground"
                    onClick={() => {
                      setConfiguring(p.id);
                      setClientId("");
                      setClientSecret("");
                    }}
                  >
                    {p.configured ? "Update credentials" : "Configure"}
                  </Button>
                )}

                {isExpanded && (
                  <div className="space-y-2 border-t border-border pt-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Client ID</Label>
                      <Input
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="paste client ID..."
                        className="text-xs h-8"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Client Secret</Label>
                      <Input
                        type="password"
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                        placeholder="paste client secret..."
                        className="text-xs h-8"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="text-xs h-7"
                        disabled={!clientId.trim() || !clientSecret.trim()}
                        onClick={() => handleConfigure(p.id)}
                      >
                        Save
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-xs h-7"
                        onClick={() => {
                          setConfiguring(null);
                          setClientId("");
                          setClientSecret("");
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Connected accounts summary */}
      {connections.length > 0 && (
        <div>
          <h2 className="text-sm font-medium mb-2">
            Active connections ({connections.length})
          </h2>
          <div className="rounded-lg border border-border bg-card">
            {connections.map((conn) => (
              <div
                key={conn.id}
                className="flex items-center justify-between px-3 py-2 border-b border-border last:border-b-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-sm font-semibold w-6 text-center shrink-0">
                    {conn.provider_icon}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-medium">
                      {conn.provider_name}
                      {conn.account_label && (
                        <span className="text-muted-foreground font-normal ml-1.5">
                          {conn.account_label}
                        </span>
                      )}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      connected {new Date(conn.created_at).toLocaleString()}
                      {conn.expires_at &&
                        new Date(conn.expires_at) <= new Date() && (
                          <Badge
                            variant="destructive"
                            className="ml-1.5 text-[9px] py-0"
                          >
                            expired
                          </Badge>
                        )}
                    </p>
                  </div>
                  <Badge variant="secondary" className="text-[10px] shrink-0 font-mono">
                    {conn.provider_slug.toUpperCase()}_ACCESS_TOKEN
                  </Badge>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => handleDisconnect(conn.id)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
