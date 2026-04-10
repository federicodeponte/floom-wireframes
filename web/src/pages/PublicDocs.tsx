import { useEffect, useState } from "react";
import { publicApi } from "@/lib/api";
import { DocsRenderer } from "./AppDocs";
import { Github, ArrowRight, Sparkles } from "lucide-react";

const FLOOM_DOCKER_REPO_URL = "https://github.com/floomhq/floom-docker";

type AppDocsData = {
  name: string;
  description: string;
  base_url: string;
  app_id: string;
  published_slug: string | null;
  actions: Record<string, unknown>;
  webhook: { enabled: boolean };
  mcp_config: { claude_desktop: Record<string, unknown>; claude_code: Record<string, unknown> };
  auth: Record<string, string>;
};

export function PublicDocs({ slug }: { slug: string }) {
  const [docs, setDocs] = useState<AppDocsData | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    publicApi
      .getAppDocs(slug)
      .then((data) => setDocs(data as unknown as AppDocsData))
      .catch((e: Error) => setErr(e.message));
  }, [slug]);

  if (err) {
    return (
      <div
        className="min-h-screen w-full flex items-center justify-center px-4"
        style={{ backgroundColor: "#fafaf7" }}
      >
        <div className="text-center">
          <h1 className="text-xl font-semibold mb-2" style={{ color: "#161512" }}>
            App not found
          </h1>
          <p className="text-sm" style={{ color: "#5a5850" }}>
            This app may have been unpublished or the link is invalid.
          </p>
        </div>
      </div>
    );
  }

  if (!docs) {
    return (
      <div className="min-h-screen w-full" style={{ backgroundColor: "#fafaf7" }} />
    );
  }

  return (
    <div
      className="min-h-screen text-foreground flex flex-col"
      style={{ backgroundColor: "#fafaf7" }}
    >
      {/* Header */}
      <header className="border-b border-border" style={{ backgroundColor: "#ffffff" }}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-3">
          <a
            href="https://floom.dev"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 min-w-0 group shrink-0"
          >
            <svg
              className="h-5 w-5 shrink-0"
              viewBox="0 0 48 48"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              style={{ color: "#161512" }}
            >
              <path
                d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z"
                fill="currentColor"
              />
            </svg>
            <span
              className="font-semibold text-sm sm:text-base tracking-tight group-hover:text-emerald-700 transition-colors"
              style={{ color: "#161512" }}
            >
              Floom Docker
            </span>
          </a>
          <div className="flex items-center gap-3 shrink-0">
            <a
              href={`#/p/${slug}`}
              className="text-sm font-medium text-emerald-600 hover:text-emerald-700 transition-colors"
            >
              Run this app
            </a>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 flex-1 w-full">
        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
        <DocsRenderer docs={docs as any} backHref={`#/p/${slug}`} isPublic />
      </main>

      {/* Footer */}
      <footer className="border-t border-border mt-10">
        <div className="bg-white border-b border-border">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-4 text-sm">
            <p className="text-muted-foreground">
              Want your own instance? Run{" "}
              <code className="px-1.5 py-0.5 rounded bg-muted text-foreground/90 text-xs font-mono">
                docker run floomhq/floom-docker
              </code>
            </p>
            <a
              href={FLOOM_DOCKER_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700 hover:text-emerald-800 transition-colors shrink-0"
            >
              <Github className="size-3.5" />
              GitHub
              <ArrowRight className="size-3" />
            </a>
          </div>
        </div>
        <div className="py-5">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="text-center sm:text-left">
              <span className="font-semibold text-foreground">Floom Docker</span>
              <span className="mx-1.5">·</span>
              <span>Turn any code into a live service</span>
            </div>
            <nav className="flex items-center gap-4">
              <a
                href={FLOOM_DOCKER_REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              >
                <Github className="size-3" />
                GitHub
              </a>
              <a
                href="#/marketplace"
                className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              >
                <Sparkles className="size-3" />
                Marketplace
              </a>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
