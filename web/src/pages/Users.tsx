import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { UserSummary } from "../lib/types";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Trash2, Pencil, Plus, Shield, User as UserIcon } from "lucide-react";

export function Users({ currentUserId }: { currentUserId?: string }) {
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Form state
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formRole, setFormRole] = useState<"admin" | "member">("member");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function loadUsers() {
    api.listUsers().then(setUsers).catch(() => {}).finally(() => setLoading(false));
  }

  useEffect(() => { loadUsers(); }, []);

  function resetForm() {
    setFormName("");
    setFormEmail("");
    setFormPassword("");
    setFormRole("member");
    setFormError(null);
    setShowForm(false);
    setEditingId(null);
  }

  function startEdit(user: UserSummary) {
    setEditingId(user.id);
    setFormName(user.name);
    setFormEmail(user.email ?? "");
    setFormPassword("");
    setFormRole(user.role);
    setFormError(null);
    setShowForm(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setSubmitting(true);

    try {
      if (editingId) {
        const body: Record<string, string> = {};
        if (formName.trim()) body.name = formName.trim();
        if (formEmail.trim()) body.email = formEmail.trim();
        if (formPassword) body.password = formPassword;
        body.role = formRole;
        await api.updateUser(editingId, body);
      } else {
        if (!formName.trim()) { setFormError("Name is required"); setSubmitting(false); return; }
        if (!formPassword || formPassword.length < 4) { setFormError("Password must be at least 4 characters"); setSubmitting(false); return; }
        await api.createUser({
          name: formName.trim(),
          email: formEmail.trim() || undefined,
          password: formPassword,
          role: formRole,
        });
      }
      resetForm();
      loadUsers();
    } catch (err) {
      setFormError((err as Error).message || "Failed to save user");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("Delete this user? This cannot be undone.")) return;
    try {
      await api.deleteUser(id);
      loadUsers();
    } catch {
      // non-fatal
    }
  }

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        Loading users...
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
        {!showForm && (
          <Button
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => { resetForm(); setShowForm(true); }}
          >
            <Plus className="size-3.5" />
            Invite user
          </Button>
        )}
      </div>

      {showForm && (
        <div className="rounded-lg border border-border bg-card p-4 mb-6">
          <h2 className="text-sm font-medium mb-3">
            {editingId ? "Edit user" : "Invite new user"}
          </h2>
          <form onSubmit={handleSubmit} className="flex flex-col gap-3 max-w-md">
            <div>
              <Label htmlFor="user-name" className="text-xs">Name</Label>
              <Input
                id="user-name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="Federico"
                className="h-8 text-sm mt-1"
                autoFocus
              />
            </div>
            <div>
              <Label htmlFor="user-email" className="text-xs">Email (optional)</Label>
              <Input
                id="user-email"
                type="email"
                value={formEmail}
                onChange={(e) => setFormEmail(e.target.value)}
                placeholder="fede@example.com"
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <Label htmlFor="user-password" className="text-xs">
                {editingId ? "New password (leave blank to keep)" : "Password"}
              </Label>
              <Input
                id="user-password"
                type="password"
                value={formPassword}
                onChange={(e) => setFormPassword(e.target.value)}
                placeholder={editingId ? "unchanged" : "min 4 characters"}
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <Label htmlFor="user-role" className="text-xs">Role</Label>
              <select
                id="user-role"
                value={formRole}
                onChange={(e) => setFormRole(e.target.value as "admin" | "member")}
                className="h-8 text-sm mt-1 w-full rounded-md border border-border bg-background px-2"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            {formError && (
              <p className="text-xs text-destructive">{formError}</p>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Button type="submit" size="sm" className="h-8" disabled={submitting}>
                {submitting ? "Saving..." : editingId ? "Save changes" : "Create user"}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8" onClick={resetForm}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      <div className="space-y-2">
        {users.map((user) => (
          <div
            key={user.id}
            className={`flex items-center gap-3 px-4 py-3 rounded-lg border transition-colors ${
              user.id === currentUserId
                ? "border-foreground/20 bg-card"
                : "border-border bg-card/50"
            }`}
          >
            <div className="flex items-center justify-center size-8 rounded-full bg-muted text-muted-foreground shrink-0">
              {user.role === "admin" ? (
                <Shield className="size-3.5" />
              ) : (
                <UserIcon className="size-3.5" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-sm">{user.name}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium uppercase tracking-wide ${
                  user.role === "admin"
                    ? "bg-amber-100 text-amber-700"
                    : "bg-muted text-muted-foreground"
                }`}>
                  {user.role}
                </span>
                {user.id === currentUserId && (
                  <span className="text-[10px] text-muted-foreground">(you)</span>
                )}
              </div>
              {user.email && (
                <span className="text-xs text-muted-foreground">{user.email}</span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-1.5"
                onClick={() => startEdit(user)}
                title="Edit user"
              >
                <Pencil className="size-3" />
              </Button>
              {user.id !== currentUserId && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-destructive hover:text-destructive"
                  onClick={() => handleDelete(user.id)}
                  title="Delete user"
                >
                  <Trash2 className="size-3" />
                </Button>
              )}
            </div>
          </div>
        ))}

        {users.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">
            No users yet. Create the first user above.
          </p>
        )}
      </div>
    </div>
  );
}
