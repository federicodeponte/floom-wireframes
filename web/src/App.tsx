import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  Plus,
  Settings,
  User as UserIcon,
  KeyRound,
  BookOpen,
  Inbox,
  Palette,
  Users,
  ExternalLink,
  LogOut,
  Bell,
} from "lucide-react";
import { Dashboard } from "./pages/Dashboard";
import { AppDetail } from "./pages/AppDetail";
import { Secrets } from "./pages/Secrets";
import { Documents } from "./pages/Documents";
import { Marketplace } from "./pages/Marketplace";
import { Workflows } from "./pages/Workflows";
import { Login } from "./pages/Login";
import { PublicRun } from "./pages/PublicRun";
import { AppDocs } from "./pages/AppDocs";
import { PublicDocs } from "./pages/PublicDocs";
import { FeedbackInbox } from "./pages/FeedbackInbox";
import { BrandingSettings } from "./pages/BrandingSettings";
import { Engine } from "./pages/Engine";
import { Analytics } from "./pages/Analytics";
import { Notifications } from "./pages/Notifications";
import { Users as UsersPage } from "./pages/Users";
import { FeedbackWidget } from "./components/FeedbackWidget";
import { api } from "./lib/api";
import type { UserSummary, Workspace } from "./lib/types";
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from "./components/ui/popover";
import { Input } from "./components/ui/input";
import { Button } from "./components/ui/button";

// Dead-simple hash-based routing. No react-router dependency for v0.
// Routes:
//   #/              -> Dashboard
//   #/apps/:id      -> AppDetail
//   #/secrets       -> Secrets
//   #/marketplace   -> Marketplace (Hub)
//   #/p/:slug       -> PublicRun (no auth required)
type RouteName =
  | "dashboard"
  | "app"
  | "app-docs"
  | "secrets"
  | "documents"
  | "users"
  | "workspaces"
  | "marketplace"
  | "workflows"
  | "engine"
  | "analytics"
  | "notifications"
  | "public"
  | "public-docs"
  | "feedback"
  | "branding"
  | "not-found";

// Common aliases/typos that should resolve to real routes instead of silently
// landing on the dashboard. Anything not in the alias table or exact match
// falls through to the 404 view so the user gets feedback.
// `hub` is kept as an alias for backwards-compatibility with older links.
const ROUTE_ALIASES: Record<string, string> = {
  knowledge: "documents",
  docs: "documents",
  doc: "documents",
  workflow: "workflows",
  apps: "dashboard",
  home: "dashboard",
  hub: "marketplace",
  settings: "secrets",
  inbox: "feedback",
};

function parseHash(hash: string): { name: RouteName; id?: string; slug?: string } {
  const clean = hash.replace(/^#/, "").replace(/^\//, "").split("?")[0];
  if (clean === "" || clean === "/") return { name: "dashboard" };
  const publicDocsMatch = clean.match(/^p\/([^/]+)\/docs$/);
  if (publicDocsMatch) return { name: "public-docs", slug: publicDocsMatch[1] };
  const publicMatch = clean.match(/^p\/([^/]+)/);
  if (publicMatch) return { name: "public", slug: publicMatch[1] };
  const appDocsMatch = clean.match(/^apps\/([^/]+)\/docs$/);
  if (appDocsMatch) return { name: "app-docs", id: appDocsMatch[1] };
  const match = clean.match(/^apps\/([^/]+)/);
  if (match) return { name: "app", id: match[1] };

  const resolved = ROUTE_ALIASES[clean] ?? clean;
  if (resolved === "dashboard") return { name: "dashboard" };
  if (resolved === "secrets") return { name: "secrets" };
  if (resolved === "documents") return { name: "documents" };
  if (resolved === "users") return { name: "users" };
  if (resolved === "workspaces") return { name: "workspaces" };
  if (resolved === "marketplace") return { name: "marketplace" };
  if (resolved === "workflows") return { name: "workflows" };
  if (resolved === "engine") return { name: "engine" };
  if (resolved === "analytics") return { name: "analytics" };
  if (resolved === "notifications") return { name: "notifications" };
  if (resolved === "feedback") return { name: "feedback" };
  if (resolved === "branding") return { name: "branding" };
  return { name: "not-found" };
}

type AuthState = "loading" | "authed" | "anon";

export function App() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  const [auth, setAuth] = useState<AuthState>("loading");
  const [currentUser, setCurrentUser] = useState<UserSummary | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<Workspace | null>(null);
  const [wsKey, setWsKey] = useState(0); // bump to force child re-render on workspace switch

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const loadWorkspaces = useCallback(() => {
    api.listWorkspaces().then((ws) => {
      setWorkspaces(ws);
      // The server resolves the active workspace from the cookie.
      // We don't know the cookie value from JS (HttpOnly), but we can infer:
      // If we haven't set an active workspace yet, default to the first one.
      setActiveWorkspace((prev) => {
        if (prev) {
          const still = ws.find((w) => w.id === prev.id);
          return still ?? ws[0] ?? null;
        }
        return ws[0] ?? null;
      });
    }).catch(() => {});
  }, []);

  const checkAuth = useCallback(() => {
    setAuth("loading");
    api
      .me()
      .then((res) => {
        setAuth(res.authenticated ? "authed" : "anon");
        if (res.authenticated && res.user) {
          setCurrentUser(res.user);
        } else {
          setCurrentUser(null);
        }
      })
      .catch(() => {
        setAuth("anon");
        setCurrentUser(null);
      });
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (auth === "authed") loadWorkspaces();
  }, [auth, loadWorkspaces]);

  async function handleSwitchWorkspace(ws: Workspace) {
    await api.switchWorkspace(ws.id);
    setActiveWorkspace(ws);
    setWsKey((k) => k + 1);
    // Navigate to dashboard on workspace switch
    window.location.hash = "#/";
  }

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
  if (route.name === "public-docs" && route.slug) {
    return <PublicDocs slug={route.slug} />;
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
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-2">
          {/* --- Left: logo + 2 primary nav items (Apps, Marketplace) --- */}
          <div className="flex items-center gap-3 sm:gap-6 min-w-0">
            <a
              href="#/"
              className="font-semibold text-base sm:text-lg tracking-tight hover:opacity-70 transition-opacity flex items-center gap-2 shrink-0"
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
                Floom<span className="text-muted-foreground hidden sm:inline"> Docker</span>
              </span>
            </a>
            <nav className="flex items-center gap-3 sm:gap-5 text-sm min-w-0">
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
                href="#/engine"
                className={
                  route.name === "engine"
                    ? "font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }
              >
                Engine
              </a>
              <a
                href="#/analytics"
                className={
                  route.name === "analytics"
                    ? "font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }
              >
                Analytics
              </a>
              <a
                href="#/documents"
                className={
                  route.name === "documents"
                    ? "font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }
              >
                Knowledge
              </a>
              <a
                href="#/marketplace"
                className={
                  route.name === "marketplace"
                    ? "font-medium"
                    : "text-muted-foreground hover:text-foreground"
                }
              >
                Marketplace
              </a>
            </nav>
          </div>

          {/* --- Right: workspace switcher, workspace gear, account avatar --- */}
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {workspaces.length > 1 && activeWorkspace && (
              <div className="hidden sm:block"><WorkspaceSwitcher
                workspaces={workspaces}
                active={activeWorkspace}
                onSwitch={handleSwitchWorkspace}
                onCreated={loadWorkspaces}
              /></div>
            )}
            <WorkspaceSettingsMenu currentRoute={route.name} />
            <AccountMenu onLogout={handleLogout} currentRoute={route.name} />
          </div>
        </div>
      </header>
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {route.name === "dashboard" && <Dashboard key={wsKey} />}
        {route.name === "app" && route.id && <AppDetail appId={route.id} />}
        {route.name === "app-docs" && route.id && <AppDocs appId={route.id} />}
        {route.name === "engine" && <Engine key={wsKey} />}
        {route.name === "analytics" && <Analytics key={wsKey} />}
        {route.name === "marketplace" && <Marketplace key={wsKey} />}
        {route.name === "workflows" && <Workflows key={wsKey} />}
        {route.name === "secrets" && <Secrets key={wsKey} />}
        {route.name === "documents" && <Documents key={wsKey} />}
        {route.name === "notifications" && <Notifications key={wsKey} />}
        {route.name === "users" && <UsersPage currentUserId={currentUser?.id} />}
        {route.name === "workspaces" && (
          <WorkspaceSettings
            workspaces={workspaces}
            active={activeWorkspace}
            onSwitch={handleSwitchWorkspace}
            onChanged={loadWorkspaces}
          />
        )}
        {route.name === "feedback" && <FeedbackInbox />}
        {route.name === "branding" && <BrandingSettings />}
        {route.name === "not-found" && <NotFound />}
      </main>
      <FeedbackWidget />
    </div>
  );
}

function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <h1 className="text-2xl font-semibold tracking-tight mb-2">Page not found</h1>
      <p className="text-sm text-muted-foreground mb-6">
        The URL <code className="font-mono bg-muted px-1.5 py-0.5 rounded">{window.location.hash || "/"}</code> does not match any known route.
      </p>
      <a
        href="#/"
        className="inline-flex items-center gap-1.5 rounded-md bg-foreground text-background text-sm font-medium px-3 py-2 hover:opacity-90 transition-opacity"
      >
        Back to Apps
      </a>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workspace Switcher (header dropdown)
// ---------------------------------------------------------------------------

function WorkspaceSwitcher({
  workspaces,
  active,
  onSwitch,
  onCreated,
}: {
  workspaces: Workspace[];
  active: Workspace;
  onSwitch: (ws: Workspace) => void;
  onCreated: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  async function handleCreate() {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const ws = await api.createWorkspace(name);
      setNewName("");
      onCreated();
      onSwitch(ws);
    } catch {
      // non-fatal
    } finally {
      setCreating(false);
    }
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md border border-border text-sm font-medium hover:bg-muted transition-colors"
          >
            {active.icon && <span>{active.icon}</span>}
            <span className="max-w-[80px] sm:max-w-[120px] truncate">{active.name}</span>
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" className="w-56 p-1" showCloseButton={false}>
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          Workspaces
        </p>
        {workspaces.map((ws) => (
          <button
            key={ws.id}
            type="button"
            onClick={() => onSwitch(ws)}
            className={`w-full text-left px-2 py-1.5 text-sm rounded-md transition-colors flex items-center gap-2 ${
              ws.id === active.id
                ? "bg-muted font-medium"
                : "hover:bg-muted"
            }`}
          >
            <span className="w-5 text-center shrink-0">
              {ws.icon || ws.name.charAt(0).toUpperCase()}
            </span>
            <span className="truncate">{ws.name}</span>
            <span className="ml-auto text-xs text-muted-foreground">
              {ws.app_count}
            </span>
          </button>
        ))}
        <div className="border-t border-border mt-1 pt-1">
          <div className="flex items-center gap-1 px-1">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New workspace..."
              className="h-7 text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-1.5 shrink-0"
              disabled={!newName.trim() || creating}
              onClick={handleCreate}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Workspace Settings dropdown (gear icon) — per-workspace settings ONLY
// Current-workspace scope: Secrets, Knowledge, Workflows.
// Account-level items (Workspaces, Branding, Inbox) live in AccountMenu.
// ---------------------------------------------------------------------------

function MenuItem({
  href,
  icon,
  label,
  active,
  external,
  onClick,
  danger,
}: {
  href?: string;
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  external?: boolean;
  onClick?: () => void;
  danger?: boolean;
}) {
  const baseClasses = `w-full text-left flex items-center gap-2 px-2 py-1.5 text-sm rounded-md transition-colors ${
    active
      ? "bg-muted font-medium"
      : danger
        ? "text-destructive hover:bg-destructive/10"
        : "hover:bg-muted"
  }`;
  if (href) {
    return (
      <PopoverClose
        render={
          <a
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noreferrer" : undefined}
            className={baseClasses}
          >
            <span className="text-muted-foreground">{icon}</span>
            <span className="flex-1">{label}</span>
            {external && <ExternalLink className="size-3 text-muted-foreground" />}
          </a>
        }
      />
    );
  }
  return (
    <PopoverClose
      render={
        <button type="button" onClick={onClick} className={baseClasses}>
          <span className="text-muted-foreground">{icon}</span>
          <span className="flex-1">{label}</span>
        </button>
      }
    />
  );
}

function WorkspaceSettingsMenu({ currentRoute }: { currentRoute: RouteName }) {
  const isActive = currentRoute === "secrets" || currentRoute === "notifications";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={`inline-flex items-center justify-center gap-1.5 h-9 px-2 sm:px-2.5 rounded-md border border-transparent transition-colors ${
              isActive
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            }`}
            aria-label="Workspace settings"
            title="Workspace settings"
          >
            <Settings className="size-4" />
            <span className="hidden sm:inline text-sm">Settings</span>
          </button>
        }
      />
      <PopoverContent align="end" className="w-52 p-1" showCloseButton={false}>
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          Workspace
        </p>
        <MenuItem
          href="#/secrets"
          icon={<KeyRound className="size-3.5" />}
          label="Secrets"
          active={currentRoute === "secrets"}
        />
        <MenuItem
          href="#/notifications"
          icon={<Bell className="size-3.5" />}
          label="Notifications"
          active={currentRoute === "notifications"}
        />
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Account menu (avatar button) — account-level items
// Inbox, Branding, Manage workspaces, Docs, Log out.
// ---------------------------------------------------------------------------

function AccountMenu({
  onLogout,
  currentRoute,
}: {
  onLogout: () => void;
  currentRoute: RouteName;
}) {
  const isActive =
    currentRoute === "feedback" ||
    currentRoute === "branding" ||
    currentRoute === "workspaces" ||
    currentRoute === "users";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={`inline-flex items-center justify-center gap-1.5 h-9 px-2 sm:px-2.5 rounded-full border transition-colors ${
              isActive
                ? "border-foreground/30 bg-muted"
                : "border-border hover:bg-muted"
            }`}
            aria-label="Account menu"
            title="Account"
          >
            <UserIcon className="size-4 text-muted-foreground" />
            <span className="hidden sm:inline text-sm">Account</span>
          </button>
        }
      />
      <PopoverContent align="end" className="w-56 p-1" showCloseButton={false}>
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          Account
        </p>
        <MenuItem
          href="#/feedback"
          icon={<Inbox className="size-3.5" />}
          label="Inbox"
          active={currentRoute === "feedback"}
        />
        <MenuItem
          href="#/branding"
          icon={<Palette className="size-3.5" />}
          label="Branding"
          active={currentRoute === "branding"}
        />
        <MenuItem
          href="#/users"
          icon={<Users className="size-3.5" />}
          label="Users"
          active={currentRoute === "users"}
        />
        <MenuItem
          href="#/workspaces"
          icon={<Users className="size-3.5" />}
          label="Manage workspaces"
          active={currentRoute === "workspaces"}
        />
        <MenuItem
          href="https://github.com/floomhq/floom-docker"
          icon={<BookOpen className="size-3.5" />}
          label="Docs"
          external
        />
        <div className="my-1 h-px bg-border" />
        <MenuItem
          icon={<LogOut className="size-3.5" />}
          label="Log out"
          onClick={onLogout}
          danger
        />
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Workspace Settings page
// ---------------------------------------------------------------------------

function WorkspaceSettings({
  workspaces,
  active,
  onSwitch,
  onChanged,
}: {
  workspaces: Workspace[];
  active: Workspace | null;
  onSwitch: (ws: Workspace) => void;
  onChanged: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  async function handleCreate() {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    try {
      await api.createWorkspace(name);
      setNewName("");
      onChanged();
    } catch {
      // non-fatal
    } finally {
      setCreating(false);
    }
  }

  async function handleRename(id: string) {
    const name = editName.trim();
    if (!name) return;
    try {
      await api.renameWorkspace(id, name);
      setEditingId(null);
      setEditName("");
      onChanged();
    } catch {
      // non-fatal
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("Delete this workspace? Apps will be moved to the Default workspace.")) return;
    try {
      await api.deleteWorkspace(id);
      onChanged();
      if (active?.id === id) {
        const def = workspaces.find((w) => w.slug === "default");
        if (def) onSwitch(def);
      }
    } catch {
      // non-fatal
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight mb-6">Workspaces</h1>

      <div className="space-y-2 mb-6">
        {workspaces.map((ws) => (
          <div
            key={ws.id}
            className={`flex items-center gap-3 px-4 py-3 rounded-lg border transition-colors ${
              active?.id === ws.id
                ? "border-foreground/20 bg-card"
                : "border-border bg-card/50"
            }`}
          >
            <span className="text-lg w-7 text-center shrink-0">
              {ws.icon || ws.name.charAt(0).toUpperCase()}
            </span>
            {editingId === ws.id ? (
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="h-8 text-sm max-w-xs"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRename(ws.id);
                  if (e.key === "Escape") { setEditingId(null); setEditName(""); }
                }}
              />
            ) : (
              <div className="flex-1 min-w-0">
                <span className="font-medium text-sm">{ws.name}</span>
                <span className="text-xs text-muted-foreground ml-2">
                  {ws.app_count} {ws.app_count === 1 ? "app" : "apps"}
                </span>
              </div>
            )}
            <div className="flex items-center gap-2 ml-auto shrink-0">
              {active?.id === ws.id && (
                <span className="text-xs text-muted-foreground">Active</span>
              )}
              {active?.id !== ws.id && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => onSwitch(ws)}
                >
                  Switch
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  setEditingId(ws.id);
                  setEditName(ws.name);
                }}
              >
                <Settings className="size-3" />
              </Button>
              {ws.slug !== "default" && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-destructive hover:text-destructive"
                  onClick={() => handleDelete(ws.id)}
                >
                  Delete
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2 max-w-md">
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New workspace name..."
          className="h-9"
          onKeyDown={(e) => {
            if (e.key === "Enter") handleCreate();
          }}
        />
        <Button
          size="sm"
          className="h-9"
          disabled={!newName.trim() || creating}
          onClick={handleCreate}
        >
          Create
        </Button>
      </div>
    </div>
  );
}
