import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";

interface LoginProps {
  onSuccess: () => void;
}

export function Login({ onSuccess }: LoginProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      const msg = (err as Error).message || "Invalid password";
      setError(msg);
      setSubmitting(false);
      // Re-focus so the user can retry immediately.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  return (
    <div
      className="min-h-screen w-full flex items-center justify-center px-4 py-12"
      style={{ backgroundColor: "#fafaf7" }}
    >
      <div className="w-full max-w-[400px]">
        {/* Logo + wordmark */}
        <div className="flex flex-col items-center mb-8">
          <div
            className="flex items-center justify-center mb-4"
            style={{ color: "#161512" }}
          >
            <svg
              className="h-10 w-10"
              viewBox="0 0 48 48"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                d="M10 6 Q4 6 4 12 L4 36 Q4 42 10 42 L28 42 L44 24 L28 6 Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <div
            className="text-[13px] tracking-wide uppercase"
            style={{ color: "#5a5850", letterSpacing: "0.08em" }}
          >
            Floom Docker
          </div>
        </div>

        {/* Card */}
        <div
          className="rounded-xl border p-6"
          style={{
            backgroundColor: "#ffffff",
            borderColor: "#eceae4",
            boxShadow:
              "0 1px 3px rgba(0, 0, 0, 0.04), 0 4px 20px rgba(0, 0, 0, 0.06), 0 8px 32px rgba(0, 0, 0, 0.03)",
          }}
        >
          <div className="mb-5">
            <h1
              className="text-[20px] font-semibold leading-tight"
              style={{ color: "#161512" }}
            >
              Sign in
            </h1>
            <p
              className="text-[13px] mt-1"
              style={{ color: "#5a5850" }}
            >
              Enter your password to continue.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="floom-password"
                style={{ color: "#161512" }}
                className="text-[13px] font-medium"
              >
                Password
              </Label>
              <Input
                id="floom-password"
                ref={inputRef}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={submitting}
                aria-invalid={error ? true : undefined}
                className="h-10"
                style={{
                  backgroundColor: "#ffffff",
                  borderColor: error ? "#c53030" : "#eceae4",
                  color: "#161512",
                }}
              />
              {error && (
                <div
                  role="alert"
                  className="text-[12.5px] mt-1"
                  style={{ color: "#c53030" }}
                >
                  {error}
                </div>
              )}
            </div>

            <Button
              type="submit"
              disabled={submitting || password.length === 0}
              className="h-10 text-[14px] font-medium border-0 disabled:opacity-60"
              style={{
                backgroundColor: "#059669",
                color: "#ffffff",
              }}
              onMouseEnter={(e) => {
                if (!submitting) {
                  (e.currentTarget as HTMLElement).style.backgroundColor =
                    "#047857";
                }
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.backgroundColor =
                  "#059669";
              }}
            >
              {submitting ? "Signing in..." : "Sign in"}
            </Button>
          </form>
        </div>

        <p
          className="text-center text-[11.5px] mt-6"
          style={{ color: "#6a6760" }}
        >
          Self-hosted on your infrastructure.
        </p>
      </div>
    </div>
  );
}
