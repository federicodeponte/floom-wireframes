import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  ChevronUp,
  MessageCircle,
  X,
  Trash2,
  Send,
} from "lucide-react";
import { api } from "@/lib/api";
import type { HubEntry } from "@/lib/types";
import { generateAppIcon } from "@/lib/app-icon";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/**
 * Collapse 10 raw categories into 4 display groups.
 * Unknown categories fall through as-is.
 */
const CATEGORY_MAP: Record<string, string> = {
  ai: "AI",
  seo: "AI",
  automation: "AI",
  devtools: "Developer Tools",
  tools: "Developer Tools",
  utilities: "Developer Tools",
  data: "Data",
  business: "Data",
  productivity: "Productivity",
  web: "Productivity",
};

function displayCategory(raw: string | null): string {
  if (!raw) return "Other";
  return CATEGORY_MAP[raw] ?? raw;
}

const CATEGORY_ORDER = ["All", "AI", "Developer Tools", "Data", "Productivity"];

type SortKey = "trending" | "popular" | "newest" | "deploys";

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "trending", label: "Trending" },
  { key: "popular", label: "Popular" },
  { key: "newest", label: "Newest" },
  { key: "deploys", label: "Most deployed" },
];

function timeAgo(dateStr: string): string {
  const d = new Date(dateStr + (dateStr.endsWith("Z") ? "" : "Z"));
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return d.toLocaleDateString();
}

export function Marketplace() {
  const [entries, setEntries] = useState<HubEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("All");
  const [activeSort, setActiveSort] = useState<SortKey>("trending");
  const [deployingSlug, setDeployingSlug] = useState<string | null>(null);
  const [deployError, setDeployError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .listHub(undefined, activeSort)
      .then((data) => {
        setEntries(data);
        setErr(null);
      })
      .catch((e: Error) => setErr(e.message));
  }, [activeSort]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    if (!entries) return null;
    let result = entries;
    const q = query.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q) ||
          (e.author ?? "").toLowerCase().includes(q),
      );
    }
    if (activeCategory !== "All") {
      result = result.filter(
        (e) => displayCategory(e.category) === activeCategory,
      );
    }
    // Server already sorted by activeSort; don't re-sort here
    return result;
  }, [entries, query, activeCategory]);

  function updateEntryLocally(slug: string, patch: Partial<HubEntry>) {
    setEntries((prev) =>
      prev
        ? prev.map((e) => (e.slug === slug ? { ...e, ...patch } : e))
        : prev,
    );
  }

  async function handleDeploy(entry: HubEntry) {
    setDeployingSlug(entry.slug);
    setDeployError(null);
    try {
      const repoMatch = entry.source_url.match(
        /github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/,
      );
      if (!repoMatch) {
        throw new Error(`Invalid source_url on hub entry: ${entry.source_url}`);
      }
      const repo = `${repoMatch[1]}/${repoMatch[2]}`;
      const app = await api.importFromGithub(repo);
      api.bumpHubDeployCount(entry.slug).catch(() => {});
      window.location.hash = `#/apps/${app.id}`;
    } catch (e) {
      setDeployError(`${entry.name}: ${(e as Error).message}`);
    } finally {
      setDeployingSlug(null);
    }
  }

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load marketplace: {err}
      </div>
    );
  }

  if (entries === null || filtered === null) {
    return <div className="text-sm text-muted-foreground">Loading...</div>;
  }

  return (
    <div>
      {/* Header */}
      <div className="flex items-baseline justify-between mb-1 gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Marketplace</h1>
        <span className="text-sm text-muted-foreground tabular-nums shrink-0">
          {query.trim() || activeCategory !== "All"
            ? `${filtered.length} of ${entries.length} apps`
            : `${entries.length} apps`}
        </span>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Discover and run apps instantly. Deploy to your workspace in one click.
      </p>

      {/* Search */}
      <div className="mb-5 relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search marketplace..."
          aria-label="Search marketplace"
          className="pl-9"
        />
      </div>

      {/* Category tabs */}
      <div className="mb-4 flex items-center gap-1 border-b border-border overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0 scrollbar-none">
        {CATEGORY_ORDER.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setActiveCategory(cat)}
            className={`px-3 py-2 text-sm font-medium transition-colors relative shrink-0 whitespace-nowrap ${
              activeCategory === cat
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {cat}
            {activeCategory === cat && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-foreground rounded-full" />
            )}
          </button>
        ))}
      </div>

      {/* Sort bar */}
      <div className="mb-6 flex items-center gap-1 text-sm">
        <span className="text-muted-foreground mr-1">Sort:</span>
        {SORT_OPTIONS.map((opt, i) => (
          <span key={opt.key} className="inline-flex items-center">
            {i > 0 && (
              <span className="text-muted-foreground/40 mx-1" aria-hidden="true">
                &middot;
              </span>
            )}
            <button
              type="button"
              onClick={() => setActiveSort(opt.key)}
              className={`transition-colors ${
                activeSort === opt.key
                  ? "text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {opt.label}
            </button>
          </span>
        ))}
      </div>

      {/* Deploy error */}
      {deployError && (
        <div className="mb-4 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          Failed to deploy: {deployError}
        </div>
      )}

      {/* Grid */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {entries.length === 0
              ? "No apps in the marketplace yet."
              : `No apps match${activeCategory !== "All" ? ` "${activeCategory}"` : ""}${
                  query ? ` "${query}"` : ""
                }.`}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {filtered.map((entry) => (
            <HubCard
              key={entry.id}
              entry={entry}
              deploying={deployingSlug === entry.slug}
              onDeploy={() => handleDeploy(entry)}
              onVoteUpdate={(voted, count) =>
                updateEntryLocally(entry.slug, { vote_count: count })
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

type HubComment = {
  id: string;
  text: string;
  created_at: string;
  is_own: boolean;
};

function HubCard({
  entry,
  deploying,
  onDeploy,
  onVoteUpdate,
}: {
  entry: HubEntry;
  deploying: boolean;
  onDeploy: () => void;
  onVoteUpdate: (voted: boolean, count: number) => void;
}) {
  const category = displayCategory(entry.category);
  const [voted, setVoted] = useState(false);
  const [voteCount, setVoteCount] = useState(entry.vote_count ?? 0);
  const [commentCount, setCommentCount] = useState(entry.comment_count ?? 0);
  const [showComments, setShowComments] = useState(false);
  const [comments, setComments] = useState<HubComment[]>([]);
  const [commentText, setCommentText] = useState("");
  const [loadingComments, setLoadingComments] = useState(false);
  const [voteBusy, setVoteBusy] = useState(false);

  // Check if current user voted on mount
  useEffect(() => {
    api.getHubVotes(entry.slug).then((r) => {
      setVoted(r.voted);
      setVoteCount(r.count);
    }).catch(() => {});
  }, [entry.slug]);

  async function handleVote() {
    if (voteBusy) return;
    setVoteBusy(true);
    try {
      const res = await api.toggleHubVote(entry.slug);
      setVoted(res.voted);
      setVoteCount(res.count);
      onVoteUpdate(res.voted, res.count);
    } catch {
      // ignore
    } finally {
      setVoteBusy(false);
    }
  }

  async function toggleComments() {
    const next = !showComments;
    setShowComments(next);
    if (next) {
      setLoadingComments(true);
      try {
        const list = await api.listHubComments(entry.slug);
        setComments(list);
      } catch {
        // ignore
      } finally {
        setLoadingComments(false);
      }
    }
  }

  async function postComment() {
    const text = commentText.trim();
    if (!text) return;
    try {
      const created = await api.addHubComment(entry.slug, text);
      setComments((prev) => [{ ...created, is_own: true }, ...prev]);
      setCommentCount((c) => c + 1);
      setCommentText("");
    } catch {
      // ignore
    }
  }

  async function deleteComment(id: string) {
    try {
      await api.deleteHubComment(id);
      setComments((prev) => prev.filter((c) => c.id !== id));
      setCommentCount((c) => Math.max(0, c - 1));
    } catch {
      // ignore
    }
  }

  const iconSrc = generateAppIcon(entry.name, entry.icon);

  return (
    <div className="flex flex-col rounded-lg border border-border bg-card p-5 hover:ring-1 hover:ring-foreground/10 transition-all">
      {/* Name + icon */}
      <div className="flex items-center gap-2.5">
        <img src={iconSrc} alt="" className="size-8 rounded-lg shrink-0" />
        <h3 className="text-base font-semibold text-foreground truncate">
          {entry.name}
        </h3>
      </div>

      {/* Description */}
      <p className="mt-1.5 text-sm text-muted-foreground line-clamp-2 min-h-[2.5rem]">
        {entry.description}
      </p>

      {/* Author + category */}
      <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        {entry.author && <span>by {entry.author}</span>}
        {entry.author && category && <span aria-hidden="true">&middot;</span>}
        {category && (
          <span className="lowercase">{category.toLowerCase()}</span>
        )}
        {entry.deploy_count > 0 && (
          <>
            <span aria-hidden="true">&middot;</span>
            <span className="tabular-nums">
              {entry.deploy_count} {entry.deploy_count === 1 ? "deploy" : "deploys"}
            </span>
          </>
        )}
      </div>

      {/* Vote + Comment bar */}
      <div className="mt-3 flex items-center gap-4 text-xs">
        <button
          type="button"
          onClick={handleVote}
          disabled={voteBusy}
          className={`inline-flex items-center gap-1 transition-colors ${
            voted
              ? "text-emerald-600 font-medium"
              : "text-muted-foreground hover:text-foreground"
          }`}
          title={voted ? "Remove upvote" : "Upvote"}
        >
          <ChevronUp className={`size-3.5 ${voted ? "stroke-[2.5]" : ""}`} />
          <span className="tabular-nums">{voteCount}</span>
        </button>
        <button
          type="button"
          onClick={toggleComments}
          className={`inline-flex items-center gap-1 transition-colors ${
            showComments
              ? "text-foreground font-medium"
              : "text-muted-foreground hover:text-foreground"
          }`}
          title="Comments"
        >
          <MessageCircle className="size-3.5" />
          <span className="tabular-nums">{commentCount}</span>
        </button>
      </div>

      {/* Comment section */}
      {showComments && (
        <div className="mt-3 border-t border-border/50 pt-3">
          {loadingComments ? (
            <p className="text-xs text-muted-foreground">Loading...</p>
          ) : (
            <>
              {comments.length === 0 && (
                <p className="text-xs text-muted-foreground mb-2">
                  No comments yet.
                </p>
              )}
              <div className="flex flex-col gap-2 max-h-[200px] overflow-y-auto mb-2">
                {comments.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-start gap-2 text-xs group"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-foreground whitespace-pre-wrap break-words">
                        {c.text}
                      </p>
                      <span className="text-muted-foreground text-[10px]">
                        {timeAgo(c.created_at)}
                      </span>
                    </div>
                    {c.is_own && (
                      <button
                        type="button"
                        onClick={() => deleteComment(c.id)}
                        className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive transition-all shrink-0 mt-0.5"
                        title="Delete comment"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      postComment();
                    }
                  }}
                  placeholder="Add a comment..."
                  className="flex-1 h-7 px-2 rounded border border-border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-foreground/20"
                />
                <button
                  type="button"
                  onClick={postComment}
                  disabled={!commentText.trim()}
                  className="inline-flex items-center justify-center h-7 w-7 rounded border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40"
                  title="Post comment"
                >
                  <Send className="size-3" />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Actions */}
      <div className="mt-4 pt-3 border-t border-border/50 flex items-center justify-between">
        <a
          href={entry.source_url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalLink className="size-3" />
          Source
        </a>
        <div className="flex items-center gap-2">
          {entry.try_url && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                window.open(entry.try_url, "_blank");
              }}
              className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md border border-emerald-600/30 text-emerald-700 dark:text-emerald-400 text-xs font-medium hover:bg-emerald-600/5 transition-colors cursor-pointer"
              title="Run this app (no deploy needed)"
            >
              <Play className="size-3" />
              Run
            </button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-3 text-xs"
            onClick={onDeploy}
            disabled={deploying}
            title="Deploy to my workspace"
          >
            {deploying ? (
              <>
                <Loader2 className="size-3 mr-1 animate-spin" />
                Deploying
              </>
            ) : (
              <>
                <Plus className="size-3 mr-1" />
                Deploy
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
