import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Plus, Settings } from "lucide-react";
import { Dashboard } from "./pages/Dashboard";
import { AppDetail } from "./pages/AppDetail";
import { Secrets } from "./pages/Secrets";
import { Login } from "./pages/Login";
import { PublicRun } from "./pages/PublicRun";
import { api } from "./lib/api";
import type { Workspace } from "./lib/types";
import { Popover, PopoverTrigger, PopoverContent } from "./components/ui/popover";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";

// Dead-simple hash-based routing. No react-router dependency for v0.
// Routes:
//   #/              -> Dashboard
//   #/apps/:id      -> AppDetail
//   #/secrets       -> Secrets
//   #/p/:slug       -> PublicRun (no auth required)
function parseHash(hash: string): { name: "dashboard" | "app" | "secrets" | "public"; id?: string; slug?: string } {
  const clean = hash.replace(/^#/, "").replace(/^\//, "");
  if (clean === "" || clean === "/") return { name: "dashboard" };
  if (clean === "secrets") return { name: "secrets" };
  const publicMatch = clean.match(/^p\/([^/]+)/);
  if (publicMatch) return { name: "public", slug: publicMatch[1] };
  const match = clean.match(/^apps\/([^/]+)/);
  if (match) return { name: "app", id: match[1] };
  return { name: "dashboard" };
}

type AuthState = "loading" | "authed" | "anon";

export function App() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  const [auth, setAuth] = useState<AuthState>("loading");

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const checkAuth = useCallback(() => {
    setAuth("loading");
    api
      .me()
      .then((res) => {
        setAuth(res.authenticated ? "authed" : "anon");
      })
      .catch(() => {
        setAuth("anon");
      });
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // ignore; we reload regardless
    }
    window.location.reload();
  }

  // Public routes bypass auth entirely
  if (route.name === "public" && route.slug) {
    return <PublicRun slug={route.slug} />;
  }

  if (auth === "loading") {
    // Blank canvas in Floom colors while we probe /api/auth/me.
    return (
      <div
        className="min-h-screen w-full"
        style={{ backgroundColor: "#fafaf7" }}
      />
    );
  }

  if (auth === "anon") {
    return <Login onSuccess={checkAuth} />;
  }

  return (
    <div
      className="min-h-screen text-foreground"
      style={{ backgroundColor: "#fafaf7" }}
    >
      <header className="border-b border-border" style={{ backgroundColor: "#ffffff" }}>
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <a
            href="#/"
            className="font-semibold text-lg tracking-tight hover:opacity-70 transition-opacity flex items-center gap-2"
          >
            <svg
              className="h-5 w-5"
              viewBox="0 0 48 48"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z"
                fill="currentColor"
              />
            </svg>
            <span>
              Floom<span className="text-muted-foreground"> Docker</span>
            </span>
          </a>
          <nav className="flex items-center gap-5 text-sm">
            <a
              href="#/"
              className={
                route.name === "dashboard"
                  ? "font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }
            >
              Apps
            </a>
            <a
              href="#/secrets"
              className={
                route.name === "secrets"
                  ? "font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }
            >
              Secrets
            </a>
            <a
              href="https://github.com/floomhq/floom-docker"
              target="_blank"
              rel="noreferrer"
              className="text-muted-foreground hover:text-foreground"
            >
              Docs
            </a>
            <button
              type="button"
              onClick={handleLogout}
              className="text-muted-foreground hover:text-foreground cursor-pointer"
            >
              Log out
            </button>
          </nav>
        </div>
      </header>
      <main className="max-w-6xl mx-auto px-6 py-8">
        {route.name === "dashboard" && <Dashboard />}
        {route.name === "app" && route.id && <AppDetail appId={route.id} />}
        {route.name === "secrets" && <Secrets />}
      </main>
    </div>
  );
}
