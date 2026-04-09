import { useState } from "react";
import { Github, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { AppSummary } from "@/lib/types";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Optional initial repo value (e.g. prefilled from a Hub card click).
  initialRepo?: string;
  initialBranch?: string;
  onImported?: (app: AppSummary) => void;
};

export function ImportFromGithubDialog({
  open,
  onOpenChange,
  initialRepo = "",
  initialBranch = "",
  onImported,
}: Props) {
  const [repo, setRepo] = useState(initialRepo);
  const [branch, setBranch] = useState(initialBranch);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Reset state when dialog opens so it never shows stale values.
  function handleOpenChange(next: boolean) {
    if (next) {
      setRepo(initialRepo);
      setBranch(initialBranch);
      setErr(null);
      setLoading(false);
    }
    onOpenChange(next);
  }

  async function handleImport() {
    const trimmed = repo.trim();
    if (!trimmed) {
      setErr("Please enter a GitHub repo URL or owner/name");
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const app = await api.importFromGithub(trimmed, branch.trim() || undefined);
      onImported?.(app);
      onOpenChange(false);
      window.location.hash = `#/apps/${app.id}`;
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Github className="size-5" />
            Import from GitHub
          </DialogTitle>
          <DialogDescription>
            Paste a public GitHub repo that has a{" "}
            <code className="font-mono bg-muted px-1 py-0.5 rounded text-xs">floom.json</code>{" "}
            at its root. Floom will fetch it, build the image, and deploy the app.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">
              Repo
            </label>
            <Input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="github.com/user/repo"
              disabled={loading}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") handleImport();
              }}
            />
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">
              Branch{" "}
              <span className="text-muted-foreground/70">(optional, defaults to main)</span>
            </label>
            <Input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="main"
              disabled={loading}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleImport();
              }}
            />
          </div>
          {err && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
              {err}
            </div>
          )}
          {loading && (
            <div className="rounded-md border border-border bg-muted/50 p-2.5 text-xs text-muted-foreground flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" />
              Fetching manifest, downloading repo, building Docker image. This can take a few
              minutes.
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => handleOpenChange(false)}
            disabled={loading}
          >
            Cancel
          </Button>
          <Button onClick={handleImport} disabled={loading || !repo.trim()}>
            {loading ? (
              <>
                <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                Importing
              </>
            ) : (
              "Import"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
