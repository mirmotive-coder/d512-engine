// ─── D512 INIT STATE PANEL ────────────────────────────────────────────────────
// 5-stage initialization progress panel with per-stage timing and failure detail

import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  XCircle,
} from "lucide-react";
import type { InitStageRecord, InitStageStatus } from "../types/d512";

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function formatTime(ts: number | null): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8); // HH:MM:SS
}

function formatElapsed(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const STATUS_COLORS: Record<InitStageStatus, string> = {
  pending: "text-muted-foreground",
  in_progress: "text-primary",
  success: "text-green-400",
  failed: "text-destructive",
  skipped: "text-muted-foreground",
};

const STATUS_BG: Record<InitStageStatus, string> = {
  pending: "bg-muted/20 border-border/30",
  in_progress: "bg-primary/5 border-primary/30",
  success: "bg-green-500/5 border-green-500/20",
  failed: "bg-destructive/10 border-destructive/30",
  skipped: "bg-muted/10 border-border/20",
};

function StageIcon({ status }: { status: InitStageStatus }) {
  switch (status) {
    case "in_progress":
      return <Loader2 size={14} className="animate-spin text-primary" />;
    case "success":
      return <CheckCircle2 size={14} className="text-green-400" />;
    case "failed":
      return <XCircle size={14} className="text-destructive" />;
    case "skipped":
      return <Circle size={14} className="text-muted-foreground opacity-40" />;
    default:
      return <Circle size={14} className="text-muted-foreground opacity-40" />;
  }
}

// ─── STAGE ROW ───────────────────────────────────────────────────────────────

function StageRow({ stage }: { stage: InitStageRecord }) {
  const colorClass = STATUS_COLORS[stage.status];
  const bgClass = STATUS_BG[stage.status];

  return (
    <div
      className={`flex flex-col gap-1 p-3 rounded border transition-colors ${bgClass}`}
      data-ocid={`init-stage-${stage.stageNum}`}
    >
      <div className="flex items-center gap-2.5">
        <span className="text-muted-foreground text-xs data-mono w-4 text-right opacity-60">
          {stage.stageNum}
        </span>
        <StageIcon status={stage.status} />
        <span
          className={`text-xs font-medium data-mono truncate flex-1 ${colorClass}`}
        >
          {stage.label}
        </span>
        <div className="flex items-center gap-3 shrink-0 text-xs data-mono text-muted-foreground">
          {stage.startedAt && (
            <span className="opacity-60">{formatTime(stage.startedAt)}</span>
          )}
          {stage.elapsedMs !== null && (
            <span
              className={
                stage.status === "failed"
                  ? "text-destructive"
                  : "text-muted-foreground"
              }
            >
              {formatElapsed(stage.elapsedMs)}
            </span>
          )}
          {stage.status === "in_progress" && !stage.elapsedMs && (
            <span className="text-primary animate-pulse">running…</span>
          )}
        </div>
      </div>
      {stage.blockingReason && (
        <div className="flex items-start gap-2 pl-8 pt-0.5">
          <AlertTriangle
            size={11}
            className="text-destructive mt-0.5 shrink-0"
          />
          <span className="text-xs data-mono text-destructive break-words">
            {stage.blockingReason}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── OVERALL STATUS BADGE ────────────────────────────────────────────────────

type OverallStatus = "idle" | "running" | "complete" | "failed" | "degraded";

const OVERALL_BADGE: Record<
  OverallStatus,
  { label: string; className: string }
> = {
  idle: { label: "IDLE", className: "text-muted-foreground border-border/40" },
  running: {
    label: "INITIALIZING",
    className: "text-primary border-primary/40 animate-pulse",
  },
  complete: {
    label: "COMPLETE",
    className: "text-green-400 border-green-500/30",
  },
  failed: {
    label: "FAILED",
    className: "text-destructive border-destructive/40",
  },
  degraded: {
    label: "DEGRADED",
    className: "text-amber-400 border-amber-400/40",
  },
};

// ─── PANEL VARIANTS ──────────────────────────────────────────────────────────

interface InitStatePanelProps {
  stages: InitStageRecord[];
  overallStatus: OverallStatus;
  errorSummary: string | null;
  failedAt: number | null;
  /** compact = small overlay banner, full = full error screen */
  variant?: "compact" | "full";
  onRetry?: () => void;
}

export function InitStatePanel({
  stages,
  overallStatus,
  errorSummary,
  failedAt,
  variant = "full",
  onRetry,
}: InitStatePanelProps) {
  const badge = OVERALL_BADGE[overallStatus];
  const isFailed = overallStatus === "failed" || overallStatus === "degraded";

  if (variant === "compact") {
    return (
      <div
        className="flex flex-col gap-2 px-4 py-3 bg-muted/10 border-b border-border/30"
        data-ocid="init-panel-compact"
      >
        <div className="flex items-center justify-between">
          <span className="text-xs data-mono text-muted-foreground uppercase tracking-wider">
            Engine Init
          </span>
          <span
            className={`text-xs data-mono font-semibold border rounded px-2 py-0.5 ${badge.className}`}
          >
            {badge.label}
          </span>
        </div>
        <div className="grid gap-1">
          {stages.map((s) => (
            <StageRow key={s.stageNum} stage={s} />
          ))}
        </div>
      </div>
    );
  }

  // ── Full error screen ─────────────────────────────────────────────────────
  return (
    <div
      className="flex flex-1 items-center justify-center p-8 bg-background"
      data-ocid="init-panel-full"
    >
      <div className="w-full max-w-2xl flex flex-col gap-6">
        {/* Header */}
        <div className="flex items-start gap-4">
          <div className="mt-1">
            {isFailed ? (
              <XCircle size={28} className="text-destructive" />
            ) : (
              <Loader2 size={28} className="animate-spin text-primary" />
            )}
          </div>
          <div className="flex-1">
            <h2 className="font-display text-xl font-semibold text-foreground mb-1">
              {isFailed
                ? "Engine Initialization Failed"
                : "Initializing Engine…"}
            </h2>
            {errorSummary && (
              <p className="text-sm data-mono text-destructive leading-relaxed break-words">
                {errorSummary}
              </p>
            )}
            {failedAt && (
              <p className="text-xs data-mono text-muted-foreground mt-1">
                Failed at {formatTime(failedAt)}
              </p>
            )}
          </div>
          <span
            className={`text-xs data-mono font-semibold border rounded px-2.5 py-1 shrink-0 ${badge.className}`}
          >
            {badge.label}
          </span>
        </div>

        {/* Stage pipeline */}
        <div className="flex flex-col gap-1.5 border border-border/40 rounded-lg p-4 bg-card/50">
          <div className="text-xs data-mono text-muted-foreground uppercase tracking-wider mb-2 px-1">
            Initialization pipeline
          </div>
          {stages.map((s) => (
            <StageRow key={s.stageNum} stage={s} />
          ))}
        </div>

        {/* Retry */}
        {isFailed && onRetry && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onRetry}
              className="flex items-center gap-2 px-4 py-2 rounded bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity"
              data-ocid="init-retry-btn"
            >
              Retry Initialization
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
