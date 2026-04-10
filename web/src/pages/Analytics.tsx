import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  AlertTriangle,
  Calendar,
} from "lucide-react";

interface AnalyticsData {
  overview: {
    total_runs: number;
    success_rate: number;
    avg_duration_ms: number;
    active_apps: number;
  };
  runs_by_day: Array<{
    date: string;
    success: number;
    error: number;
    timeout: number;
    pending: number;
  }>;
  top_apps: Array<{
    name: string;
    run_count: number;
    success_rate: number;
    avg_duration_ms: number | null;
    last_run: string;
  }>;
  recent_errors: Array<{
    app_name: string;
    action: string;
    error_type: string | null;
    error: string | null;
    started_at: string;
  }>;
  active_schedules: Array<{
    app_name: string;
    action: string;
    schedule: string;
    schedule_human: string;
    last_run_status: string | null;
    last_run_at: string | null;
  }>;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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

export function Analytics() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAnalytics()
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) {
    return (
      <div className="text-sm text-destructive py-8 text-center">{error}</div>
    );
  }

  if (!data) {
    return (
      <div className="text-sm text-muted-foreground py-8 text-center">
        Loading analytics...
      </div>
    );
  }

  const maxBarValue = Math.max(
    ...data.runs_by_day.map((d) => d.success + d.error + d.timeout + d.pending),
    1,
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Analytics</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Workspace usage overview
        </p>
      </div>

      {/* Overview cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-muted-foreground mb-2">
              <Activity className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Total Runs
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {data.overview.total_runs.toLocaleString()}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-muted-foreground mb-2">
              <CheckCircle2 className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Success Rate
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {data.overview.total_runs === 0
                ? "--"
                : `${(data.overview.success_rate * 100).toFixed(1)}%`}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-muted-foreground mb-2">
              <Clock className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Avg Duration
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {data.overview.avg_duration_ms
                ? formatDuration(data.overview.avg_duration_ms)
                : "--"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4 px-5">
            <div className="flex items-center gap-2 text-muted-foreground mb-2">
              <Cpu className="size-4" />
              <span className="text-xs font-medium uppercase tracking-wider">
                Active Apps
              </span>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              {data.overview.active_apps}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Runs over time (CSS bar chart) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">
            Runs over time
            <span className="text-muted-foreground font-normal ml-2">
              Last 14 days
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.runs_by_day.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No runs in the last 14 days
            </p>
          ) : (
            <div className="flex items-end gap-1.5" style={{ height: 160 }}>
              {data.runs_by_day.map((day) => {
                const total =
                  day.success + day.error + day.timeout + day.pending;
                const pct = total / maxBarValue;
                return (
                  <div
                    key={day.date}
                    className="flex-1 flex flex-col items-center gap-1 min-w-0"
                  >
                    <span className="text-[10px] tabular-nums text-muted-foreground">
                      {total || ""}
                    </span>
                    <div
                      className="w-full rounded-t flex flex-col-reverse overflow-hidden"
                      style={{
                        height: `${Math.max(pct * 120, total > 0 ? 4 : 0)}px`,
                      }}
                    >
                      {day.success > 0 && (
                        <div
                          className="w-full"
                          style={{
                            height: `${(day.success / total) * 100}%`,
                            backgroundColor: "#059669",
                          }}
                        />
                      )}
                      {day.error > 0 && (
                        <div
                          className="w-full"
                          style={{
                            height: `${(day.error / total) * 100}%`,
                            backgroundColor: "#dc2626",
                          }}
                        />
                      )}
                      {day.timeout > 0 && (
                        <div
                          className="w-full"
                          style={{
                            height: `${(day.timeout / total) * 100}%`,
                            backgroundColor: "#d97706",
                          }}
                        />
                      )}
                      {day.pending > 0 && (
                        <div
                          className="w-full"
                          style={{
                            height: `${(day.pending / total) * 100}%`,
                            backgroundColor: "#9ca3af",
                          }}
                        />
                      )}
                    </div>
                    <span className="text-[10px] text-muted-foreground truncate w-full text-center">
                      {formatDate(day.date)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex items-center gap-4 mt-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm"
                style={{ backgroundColor: "#059669" }}
              />
              Success
            </span>
            <span className="flex items-center gap-1">
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm"
                style={{ backgroundColor: "#dc2626" }}
              />
              Error
            </span>
            <span className="flex items-center gap-1">
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm"
                style={{ backgroundColor: "#d97706" }}
              />
              Timeout
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Two-column: top apps + recent errors */}
      <div className="grid md:grid-cols-2 gap-4">
        {/* Top apps */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Top apps
              <span className="text-muted-foreground font-normal ml-2">
                Last 30 days
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data.top_apps.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No runs yet
              </p>
            ) : (
              <div className="divide-y divide-border">
                {data.top_apps.map((app, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between py-2.5 gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">
                        {app.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {app.run_count} runs,{" "}
                        {(app.success_rate * 100).toFixed(0)}% success
                        {app.avg_duration_ms
                          ? `, avg ${formatDuration(app.avg_duration_ms)}`
                          : ""}
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {timeAgo(app.last_run)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent errors */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 text-destructive" />
              Recent errors
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data.recent_errors.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No errors
              </p>
            ) : (
              <div className="divide-y divide-border">
                {data.recent_errors.map((err, i) => (
                  <div key={i} className="py-2.5">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="text-sm font-medium truncate">
                        {err.app_name}
                      </span>
                      {err.error_type && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                          {err.error_type}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-1">
                      {err.error || "Unknown error"}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {err.action} -- {timeAgo(err.started_at)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Active schedules */}
      {data.active_schedules.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-1.5">
              <Calendar className="size-3.5" />
              Active schedules
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="divide-y divide-border">
              {data.active_schedules.map((sched, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between py-2.5 gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">
                      {sched.app_name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {sched.action} -- {sched.schedule_human}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    {sched.last_run_status && (
                      <Badge
                        variant={
                          sched.last_run_status === "success"
                            ? "default"
                            : sched.last_run_status === "error" ||
                                sched.last_run_status === "timeout"
                              ? "destructive"
                              : "outline"
                        }
                        className="text-[10px]"
                      >
                        {sched.last_run_status}
                      </Badge>
                    )}
                    {sched.last_run_at && (
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {timeAgo(sched.last_run_at)}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
