import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Shield,
  ShieldAlert,
  Info,
  X,
  ChevronDown,
  ChevronRight,
  Play,
  Loader2,
  XCircle,
  Circle,
} from "lucide-react";

type CanaryState = {
  ok: boolean | null;
  status: string;
  app_id?: string | null;
  app_name?: string | null;
  run_id?: string | null;
  duration_ms?: number | null;
  output_size?: number;
  error?: string | null;
  checked_at?: string;
  message?: string;
};

interface Alert {
  id: string;
  level: string;
  category: string;
  title: string;
  detail: string | null;
  app_id: string | null;
  resolved: boolean;
  created_at: string;
}

type OverallStatus = "healthy" | "degraded" | "critical";

function levelColor(level: string): string {
  switch (level) {
    case "critical":
      return "text-red-600";
    case "warning":
      return "text-amber-600";
    case "info":
      return "text-blue-600";
    default:
      return "text-muted-foreground";
  }
}

function levelBg(level: string): string {
  switch (level) {
    case "critical":
      return "bg-red-50 border-red-200";
    case "warning":
      return "bg-amber-50 border-amber-200";
    case "info":
      return "bg-blue-50 border-blue-200";
    default:
      return "bg-muted/30 border-border";
  }
}

function levelBadgeVariant(level: string): "destructive" | "outline" | "default" {
  switch (level) {
    case "critical":
      return "destructive";
    case "warning":
      return "outline";
    default:
      return "default";
  }
}

function LevelIcon({ level, className }: { level: string; className?: string }) {
  switch (level) {
    case "critical":
      return <ShieldAlert className={className} />;
    case "warning":
      return <AlertTriangle className={className} />;
    case "info":
      return <Info className={className} />;
    default:
      return <Activity className={className} />;
  }
}

function categoryLabel(category: string): string {
  const map: Record<string, string> = {
    secret: "Secrets",
    oauth: "OAuth",
    docker: "Docker",
    disk: "Disk",
    failure_rate: "Failure Rate",
    schedule: "Schedule",
    stale_app: "Stale App",
  };
  return map[category] || category;
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function Monitoring() {
  const [activeAlerts, setActiveAlerts] = useState<Alert[]>([]);
  const [resolvedAlerts, setResolvedAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [resolvingIds, setResolvingIds] = useState<Set<string>>(new Set());
  const [canary, setCanary] = useState<CanaryState | null>(null);
  const [canaryRunning, setCanaryRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const [active, resolved, canaryResult] = await Promise.all([
        api.listAlerts({ resolved: "false" }),
        api.listAlerts({ resolved: "true" }),
        api.getCanary().catch(() => null),
      ]);
      setActiveAlerts(active);
      setResolvedAlerts(resolved);
      if (canaryResult) setCanary(canaryResult as CanaryState);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const runCanaryNow = useCallback(async () => {
    setCanaryRunning(true);
    try {
      const result = await api.runCanary();
      setCanary(result as CanaryState);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCanaryRunning(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 30_000); // Refresh every 30s
    return () => clearInterval(interval);
  }, [load]);

  async function handleResolve(id: string) {
    setResolvingIds((prev) => new Set(prev).add(id));
    try {
      await api.resolveAlert(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setResolvingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  // Determine overall status.
  const overallStatus: OverallStatus = activeAlerts.some(
    (a) => a.level === "critical",
  )
    ? "critical"
    : activeAlerts.some((a) => a.level === "warning")
      ? "degraded"
      : "healthy";

  const statusConfig = {
    healthy: {
      label: "All systems operational",
      color: "text-emerald-600",
      bg: "bg-emerald-50 border-emerald-200",
      Icon: CheckCircle2,
    },
    degraded: {
      label: "Some issues detected",
      color: "text-amber-600",
      bg: "bg-amber-50 border-amber-200",
      Icon: AlertTriangle,
    },
    critical: {
      label: "Critical issues",
      color: "text-red-600",
      bg: "bg-red-50 border-red-200",
      Icon: ShieldAlert,
    },
  };

  const status = statusConfig[overallStatus];

  // Group active alerts by level.
  const criticalAlerts = activeAlerts.filter((a) => a.level === "critical");
  const warningAlerts = activeAlerts.filter((a) => a.level === "warning");
  const infoAlerts = activeAlerts.filter((a) => a.level === "info");

  if (loading) {
    return (
      <div className="text-sm text-muted-foreground py-8 text-center">
        Loading monitoring data...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
          <Shield className="size-5" />
          Monitoring
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          System health and alert management
        </p>
      </div>

      {error && (
        <div className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
          {error}
        </div>
      )}

      {/* System status banner */}
      <Card className={`border ${status.bg}`}>
        <CardContent className="py-4 px-5">
          <div className="flex items-center gap-3">
            <status.Icon className={`size-6 ${status.color}`} />
            <div>
              <p className={`text-sm font-semibold ${status.color}`}>
                {status.label}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {activeAlerts.length === 0
                  ? "No active alerts"
                  : `${activeAlerts.length} active alert${activeAlerts.length !== 1 ? "s" : ""}`}
                {" -- "}
                Checks run every 5 minutes
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Canary deep health check */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">Deep health check</CardTitle>
        </CardHeader>
        <CardContent className="pb-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {canary === null || canary.ok === null ? (
                <Circle className="size-4 text-muted-foreground shrink-0" />
              ) : canary.ok ? (
                <CheckCircle2 className="size-4 text-emerald-500 shrink-0" />
              ) : (
                <XCircle className="size-4 text-red-600 shrink-0" />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  App dispatch → container exit
                </p>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">
                  {canary === null || canary.ok === null
                    ? canary?.message || "Canary has not run yet"
                    : canary.ok
                      ? `${canary.app_name ?? "canary"} ran successfully${
                          canary.duration_ms != null
                            ? ` in ${canary.duration_ms}ms`
                            : ""
                        }${
                          canary.output_size != null
                            ? ` (${canary.output_size} bytes output)`
                            : ""
                        }`
                      : canary.error || `status: ${canary.status}`}
                </p>
                {canary?.checked_at && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Last checked {timeAgo(canary.checked_at)}
                  </p>
                )}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={canaryRunning}
              onClick={runCanaryNow}
              className="shrink-0"
            >
              {canaryRunning ? (
                <>
                  <Loader2 className="size-3.5 mr-1.5 animate-spin" />
                  Running...
                </>
              ) : (
                <>
                  <Play className="size-3.5 mr-1.5" />
                  Run now
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-red-600 mb-2">
              <ShieldAlert className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Critical
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {criticalAlerts.length}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-amber-600 mb-2">
              <AlertTriangle className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Warning
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {warningAlerts.length}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-blue-600 mb-2">
              <Info className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Info
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {infoAlerts.length}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Active alerts */}
      {activeAlerts.length > 0 ? (
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground uppercase tracking-wider">
            Active Alerts
          </h2>
          {[...criticalAlerts, ...warningAlerts, ...infoAlerts].map((alert) => (
            <Card
              key={alert.id}
              className={`border ${levelBg(alert.level)}`}
            >
              <CardContent className="py-3.5 px-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <LevelIcon
                      level={alert.level}
                      className={`size-4 mt-0.5 shrink-0 ${levelColor(alert.level)}`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium">
                          {alert.title}
                        </span>
                        <Badge
                          variant={levelBadgeVariant(alert.level)}
                          className="text-[10px] px-1.5 py-0"
                        >
                          {alert.level}
                        </Badge>
                        <Badge
                          variant="outline"
                          className="text-[10px] px-1.5 py-0"
                        >
                          {categoryLabel(alert.category)}
                        </Badge>
                      </div>
                      {alert.detail && (
                        <p className="text-xs text-muted-foreground mt-1">
                          {alert.detail}
                        </p>
                      )}
                      <p className="text-[11px] text-muted-foreground mt-1">
                        {timeAgo(alert.created_at)}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 shrink-0"
                    disabled={resolvingIds.has(alert.id)}
                    onClick={() => handleResolve(alert.id)}
                    title="Resolve alert"
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <Card>
          <CardContent className="py-8 text-center">
            <CheckCircle2 className="size-8 text-emerald-500 mx-auto mb-2" />
            <p className="text-sm font-medium">No active alerts</p>
            <p className="text-xs text-muted-foreground mt-1">
              All monitoring checks are passing
            </p>
          </CardContent>
        </Card>
      )}

      {/* Resolved alerts (collapsed) */}
      {resolvedAlerts.length > 0 && (
        <div>
          <button
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
            onClick={() => setShowResolved(!showResolved)}
          >
            {showResolved ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
            <span className="font-medium uppercase tracking-wider text-xs">
              Resolved ({resolvedAlerts.length})
            </span>
          </button>

          {showResolved && (
            <div className="mt-3 space-y-2">
              {resolvedAlerts.slice(0, 50).map((alert) => (
                <Card key={alert.id} className="border opacity-60">
                  <CardContent className="py-2.5 px-5">
                    <div className="flex items-center gap-3">
                      <CheckCircle2 className="size-3.5 text-emerald-500 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm truncate">
                            {alert.title}
                          </span>
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0"
                          >
                            {categoryLabel(alert.category)}
                          </Badge>
                        </div>
                      </div>
                      <span className="text-[11px] text-muted-foreground shrink-0">
                        {timeAgo(alert.created_at)}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Checks info */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">
            Monitoring Checks
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-1.5 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Secret health (missing configured secrets)
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              OAuth token expiry (24h lookahead)
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Docker daemon connectivity
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Disk space (&lt;1GB critical, &lt;5GB warning)
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Failure rate (&gt;50% in last hour)
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Schedule health (missed schedules)
            </div>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              Stale apps (failed or inactive 30d+)
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
