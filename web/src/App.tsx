import { useEffect, useState } from "react";
import { Dashboard } from "./pages/Dashboard";
import { AppDetail } from "./pages/AppDetail";
import { Secrets } from "./pages/Secrets";

// Dead-simple hash-based routing. No react-router dependency for v0.
// Routes:
//   #/              -> Dashboard
//   #/apps/:id      -> AppDetail
//   #/secrets       -> Secrets
function parseHash(hash: string): { name: "dashboard" | "app" | "secrets"; id?: string } {
  const clean = hash.replace(/^#/, "").replace(/^\//, "");
  if (clean === "" || clean === "/") return { name: "dashboard" };
  if (clean === "secrets") return { name: "secrets" };
  const match = clean.match(/^apps\/([^/]+)/);
  if (match) return { name: "app", id: match[1] };
  return { name: "dashboard" };
}

export function App() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <a
            href="#/"
            className="font-semibold text-lg tracking-tight hover:opacity-70 transition-opacity"
          >
            Floom<span className="text-muted-foreground"> Docker</span>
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
