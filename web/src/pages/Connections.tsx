import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { OAuthProvider, OAuthConnection } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ExternalLink, Trash2, Check, X } from "lucide-react";

// Inline brand SVGs keyed by provider slug. Monochrome logos render via
// currentColor (use text-foreground); Google is full-color and has its own fills.
const PROVIDER_LOGOS: Record<string, string> = {
  github:
    '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/></svg>',
  google:
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285f4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34a853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#fbbc04"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#ea4335"/></svg>',
  microsoft:
    '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M11.4 24H0V12.6h11.4V24zM24 24H12.6V12.6H24V24zM11.4 11.4H0V0h11.4v11.4zm12.6 0H12.6V0H24v11.4z"/></svg>',
  notion:
    '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933z"/></svg>',
  slack:
    '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zM18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zM15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"/></svg>',
};

function ProviderLogo({ slug, size = 32 }: { slug: string; size?: number }) {
  const svg = PROVIDER_LOGOS[slug];
  if (!svg) {
    // Fallback: first letter, no gimmick circles.
    return (
      <span
        className="inline-flex items-center justify-center font-semibold text-foreground"
        style={{ width: size, height: size }}
      >
        {slug.charAt(0).toUpperCase()}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center justify-center shrink-0 text-foreground"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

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

      {/* OAuth setup requires admins to configure a client_id + secret for each
          provider. Until we ship a hosted OAuth proxy, the happy path is just
          "add an API key as a secret". This banner makes that obvious. */}
      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
        OAuth connections require admin setup. For quick start, add API keys
        directly in{" "}
        <a href="#/secrets" className="underline font-medium">
          Secrets
        </a>
        .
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
                  <ProviderLogo slug={p.slug} size={32} />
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
                  <ProviderLogo slug={conn.provider_slug} size={20} />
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
