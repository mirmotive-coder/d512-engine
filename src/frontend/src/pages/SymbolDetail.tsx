// ─── SYMBOL DETAIL — LIVE SUPERVISION SESSION ─────────────────────────────────
// Persistent live operator session for one locked symbol.
// Channel A: heartbeat (1s) — independent timer, never freezes.
// Channel B: scoring snapshot — updates only on real canonical changes.
// Operator View: all critical info above the fold on mobile.
// Audit View: secondary, expandable only.

import { useNavigate, useParams } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Shield,
  Zap,
} from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { getMacroStateLabel } from "../engine/state-machine";
import type {
  HeartbeatState,
  SupervisionSession,
} from "../hooks/useSupervisedSession";
import { useSupervisedSession } from "../hooks/useSupervisedSession";
import type { ScoringSnapshot } from "../hooks/useSymbolSnapshot";
import { useSymbolSnapshot } from "../hooks/useSymbolSnapshot";
import type {
  CoefficientComputedStatus,
  DataHealthClass,
  EntryComponentScore,
  ExitBreakdown,
  ExitComponentScore,
  HoldBreakdown,
  HoldComponentScore,
  MacroCoefficients,
  ReleaseState,
  StateTransitionRecord,
  WhyNowBreakdown,
} from "../types/d512";

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function formatTs(ts: number | null): string {
  if (!ts) return "—";
  return `${new Date(ts).toISOString().slice(11, 19)} UTC`;
}

function formatAge(ts: number | null, now: number): string {
  if (!ts) return "—";
  const s = Math.floor((now - ts) / 1000);
  if (s < 0) return "0s";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function formatAgeMs(ms: number): string {
  if (ms < 0) return "0s";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function scoreBarColor(score: number): string {
  if (score >= 70) return "#22c55e";
  if (score >= 40) return "#f59e0b";
  return "#ef4444";
}

// ─── BADGE COMPONENTS ────────────────────────────────────────────────────────

const TierBadge = memo(function TierBadge({ tier }: { tier: string }) {
  const cls =
    tier === "CRITICAL"
      ? "bg-red-500/20 text-red-300 border-red-500/40"
      : tier === "HOT"
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : tier === "WARM"
          ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
          : "bg-muted/30 text-muted-foreground border-border/40";
  return <span className={`status-badge text-xs ${cls}`}>{tier}</span>;
});

const LaneBadge = memo(function LaneBadge({ lane }: { lane: string }) {
  const cls =
    lane === "MACRO_CORE"
      ? "bg-primary/20 text-primary border-primary/40"
      : lane === "RELEASE_UNIVERSE"
        ? "bg-green-500/15 text-green-300 border-green-500/30"
        : "bg-muted/30 text-muted-foreground border-border/40";
  return (
    <span className={`status-badge text-xs ${cls}`}>
      {lane.replace(/_/g, " ")}
    </span>
  );
});

function HealthBadge({ cls }: { cls: DataHealthClass }) {
  const color =
    cls === "DATA_READY"
      ? "text-green-400"
      : cls === "NO_DATA" || cls === "FETCH_FAILED"
        ? "text-red-400"
        : "text-amber-400";
  return <span className={`data-mono text-xs ${color}`}>{cls}</span>;
}

// ─── SESSION STATUS PILL ──────────────────────────────────────────────────────
// Lives in header — uses heartbeat channel only, ticks every 1s.

const SessionStatusPill = memo(function SessionStatusPill({
  status,
  liveTickAgeMs,
}: {
  status: string;
  liveTickAgeMs: number;
}) {
  const isLive = status === "LIVE";
  const isDegraded = status === "DEGRADED";
  const isStalled = status === "STALLED";

  const color = isLive
    ? "#22c55e"
    : isDegraded
      ? "#f59e0b"
      : isStalled
        ? "#ef4444"
        : "#6b7280";

  const label =
    status === "LIVE"
      ? "LIVE"
      : status === "DEGRADED"
        ? "DEGRADED"
        : status === "STALLED"
          ? "STALLED"
          : "NO DATA";

  return (
    <span
      className="flex items-center gap-1.5 text-[11px] data-mono px-2 py-0.5 rounded border ml-auto"
      style={{ color, borderColor: `${color}40`, background: `${color}10` }}
      data-ocid="session-status-pill"
    >
      <span
        className={
          isLive
            ? "inline-block w-1.5 h-1.5 rounded-full animate-pulse"
            : "inline-block w-1.5 h-1.5 rounded-full"
        }
        style={{ background: color }}
      />
      {label}
      {!isLive && liveTickAgeMs > 0 && (
        <span style={{ color: `${color}80` }}>
          · {formatAgeMs(liveTickAgeMs)}
        </span>
      )}
    </span>
  );
});

// ─── DEGRADED BANNER ─────────────────────────────────────────────────────────
// Shown at top when session is not LIVE.

const DegradedBanner = memo(function DegradedBanner({
  status,
  liveTickAgeMs,
}: {
  status: string;
  liveTickAgeMs: number;
}) {
  if (status === "LIVE" || status === "NO_DATA") return null;
  const isStalled = status === "STALLED";
  const color = isStalled ? "#ef4444" : "#f59e0b";
  const bg = isStalled ? "rgba(239,68,68,0.08)" : "rgba(245,158,11,0.08)";
  const border = isStalled ? "rgba(239,68,68,0.35)" : "rgba(245,158,11,0.35)";
  return (
    <div
      className="flex items-center gap-2 text-xs data-mono rounded px-3 py-2"
      style={{ background: bg, border: `1px solid ${border}`, color }}
      data-ocid="degraded-banner"
    >
      <AlertTriangle size={12} />
      <span>
        ⚠ Live feed {status.toLowerCase()} — last update{" "}
        {formatAgeMs(liveTickAgeMs)} ago — last known values shown
      </span>
    </div>
  );
});

// ─── ENTRY_NOW BANNER ─────────────────────────────────────────────────────────
// Full-width dominant green banner. Uses heartbeat for "active for Xs" counter.

const EntryNowBanner = memo(function EntryNowBanner({
  state,
  stateSince,
  now,
}: {
  state: ReleaseState;
  stateSince: number;
  now: number;
}) {
  if (state === "ENTRY_NOW") {
    const elapsed = Math.floor((now - stateSince) / 1000);
    return (
      <div
        className="rounded-lg px-4 py-3 flex flex-col gap-1"
        style={{
          background: "rgba(0,255,136,0.08)",
          border: "2px solid #00ff88",
          boxShadow:
            "0 0 20px rgba(0,255,136,0.35), 0 0 40px rgba(0,255,136,0.15)",
        }}
        data-ocid="entry-now-banner"
      >
        <div className="flex items-center gap-2">
          <Zap size={18} style={{ color: "#00ff88" }} />
          <span
            className="text-2xl font-bold tracking-widest uppercase font-mono"
            style={{ color: "#00ff88" }}
          >
            ENTRY NOW
          </span>
        </div>
        <div
          className="text-sm font-mono"
          style={{ color: "rgba(0,255,136,0.8)" }}
        >
          Live trigger confirmed
        </div>
        <div
          className="text-xs font-mono"
          style={{ color: "rgba(0,255,136,0.55)" }}
        >
          Active for {elapsed}s
        </div>
      </div>
    );
  }
  if (state === "IGNITION") {
    const elapsed = Math.floor((now - stateSince) / 1000);
    return (
      <div
        className="rounded-lg px-4 py-3 flex flex-col gap-1"
        style={{
          background: "rgba(34,197,94,0.08)",
          border: "1.5px solid rgba(34,197,94,0.6)",
          boxShadow: "0 0 14px rgba(34,197,94,0.2)",
        }}
        data-ocid="ignition-banner"
      >
        <div className="flex items-center gap-2">
          <Zap size={16} className="text-green-400" />
          <span className="text-xl font-bold tracking-widest uppercase font-mono text-green-300">
            IGNITION
          </span>
        </div>
        <div className="text-xs font-mono text-green-400/70">
          Breakout in progress · {elapsed}s
        </div>
      </div>
    );
  }
  return null;
});

// ─── STATE CHIP STYLE ────────────────────────────────────────────────────────

function getStateChipStyle(state: ReleaseState): {
  cls: string;
  label: string;
} {
  switch (state) {
    case "IDLE":
      return {
        cls: "bg-muted/40 text-muted-foreground border-border/40",
        label: "Weak — no valid release path",
      };
    case "BUILDING":
      return {
        cls: "bg-blue-500/20 text-blue-300 border-blue-500/40",
        label: "Early structure forming",
      };
    case "COMPRESSING":
      return {
        cls: "bg-blue-500/20 text-blue-300 border-blue-500/40",
        label: "Pressure forming",
      };
    case "ACCUMULATING":
      return {
        cls: "bg-blue-500/20 text-blue-300 border-blue-500/40",
        label: "Energy building",
      };
    case "LOADED":
      return {
        cls: "bg-amber-500/25 text-amber-200 border-amber-400/50",
        label: "Mature setup — trigger not yet active",
      };
    case "ARMED":
      return {
        cls: "bg-amber-400/30 text-amber-100 border-amber-300/60",
        label: "Near trigger — awaiting confirmation",
      };
    case "ENTRY_NOW":
      return {
        cls: "bg-green-500/30 text-green-200 border-green-400/60",
        label: "Trigger active now",
      };
    case "IGNITION":
      return {
        cls: "bg-green-500/25 text-green-300 border-green-500/50",
        label: "Breakout in progress",
      };
    case "EXPANSION_ACTIVE":
      return {
        cls: "bg-green-500/20 text-green-300 border-green-500/40",
        label: "Expansion active",
      };
    case "CONTINUATION_BUILD":
      return {
        cls: "bg-green-500/15 text-green-400 border-green-500/30",
        label: "Continuation building",
      };
    case "SECONDARY_IGNITION":
      return {
        cls: "bg-green-400/20 text-green-300 border-green-400/40",
        label: "Secondary ignition",
      };
    case "PARABOLIC":
      return {
        cls: "bg-yellow-400/20 text-yellow-300 border-yellow-400/40",
        label: "Parabolic move",
      };
    case "EXHAUST_RISK":
      return {
        cls: "bg-purple-500/20 text-purple-300 border-purple-500/40",
        label: "Exhaustion risk building",
      };
    case "EXIT_PRESSURE":
      return {
        cls: "bg-red-500/20 text-red-300 border-red-500/40",
        label: "Exit pressure rising",
      };
    case "EXIT_NOW":
      return {
        cls: "bg-red-500/30 text-red-200 border-red-400/60",
        label: "Exit now",
      };
    case "BLOW_OFF_RISK":
      return {
        cls: "bg-red-600/25 text-red-200 border-red-500/50",
        label: "Blow-off risk active",
      };
    case "INVALIDATED":
      return {
        cls: "bg-muted/20 text-muted-foreground/50 border-border/20",
        label: "Structure failed",
      };
    default:
      return {
        cls: "bg-muted/30 text-muted-foreground border-border/40",
        label: String(state).replace(/_/g, " "),
      };
  }
}

// ─── STATE CARD ───────────────────────────────────────────────────────────────
// Updates on scoring channel (state change) not on heartbeat ticks.

const StateCard = memo(function StateCard({
  state,
  blockerReason,
  ineligibilityReason,
  stateSince,
  now,
}: {
  state: ReleaseState;
  blockerReason: string | null | undefined;
  ineligibilityReason: string | null | undefined;
  stateSince: number;
  now: number;
}) {
  const stateInfo = getStateChipStyle(state);
  const isActive = state === "ENTRY_NOW" || state === "IGNITION";
  const showBlocker = !isActive && (blockerReason || ineligibilityReason);
  const sinceAge = formatAgeMs(now - stateSince);

  return (
    <div
      className="rounded-lg border border-border/30 bg-card/80 px-3 py-2.5 flex flex-col gap-1.5"
      data-ocid="state-card"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span
          className={`inline-flex items-center text-[11px] data-mono px-2 py-0.5 rounded border font-semibold ${stateInfo.cls}`}
        >
          {state.replace(/_/g, " ")}
        </span>
        <span className="text-xs data-mono text-foreground/70 flex-1">
          {stateInfo.label}
        </span>
        <span className="text-[10px] data-mono text-muted-foreground/50">
          Since {sinceAge}
        </span>
      </div>
      {showBlocker && (
        <div
          className="flex items-start gap-1.5 text-xs data-mono rounded px-2 py-1.5"
          style={{
            background: "rgba(245,158,11,0.08)",
            border: "1px solid rgba(245,158,11,0.3)",
          }}
          data-ocid="state-blocker-reason"
        >
          <AlertTriangle size={11} className="text-amber-400 shrink-0 mt-0.5" />
          <span>
            <span className="text-amber-400/60 mr-1">Gating reason:</span>
            <span className="text-amber-300">
              {blockerReason ?? ineligibilityReason}
            </span>
          </span>
        </div>
      )}
    </div>
  );
});

// ─── COEFFICIENT STRIP ────────────────────────────────────────────────────────
// Updates on scoring channel only (not heartbeat).
// modeEmphasis derived from committedState only — never from coefficient values.

const CoeffStrip = memo(function CoeffStrip({
  entryCoeff,
  entryStatus,
  holdCoeff,
  holdStatus,
  exitCoeff,
  exitStatus,
  modeEmphasis,
}: {
  entryCoeff: number;
  entryStatus: CoefficientComputedStatus;
  holdCoeff: number;
  holdStatus: CoefficientComputedStatus;
  exitCoeff: number;
  exitStatus: CoefficientComputedStatus;
  modeEmphasis: "ENTRY" | "HOLD" | "EXIT";
}) {
  return (
    <div className="grid grid-cols-3 gap-2" data-ocid="coeff-strip">
      <CoeffMiniCard
        label="ENTRY"
        score={entryCoeff}
        status={entryStatus}
        accentColor="#22c55e"
        isEmphasized={modeEmphasis === "ENTRY"}
      />
      <CoeffMiniCard
        label="HOLD"
        score={holdCoeff}
        status={holdStatus}
        accentColor="#f59e0b"
        gatingLabel="GATED TO IGNITION+"
        isEmphasized={modeEmphasis === "HOLD"}
      />
      <CoeffMiniCard
        label="EXIT"
        score={exitCoeff}
        status={exitStatus}
        accentColor="#ef4444"
        gatingLabel="GATED TO EXPANSION_ACTIVE+"
        isEmphasized={modeEmphasis === "EXIT"}
      />
    </div>
  );
});

function CoeffMiniCard({
  label,
  score,
  status,
  accentColor,
  gatingLabel,
  isEmphasized,
}: {
  label: string;
  score: number;
  status: CoefficientComputedStatus;
  accentColor: string;
  gatingLabel?: string;
  isEmphasized?: boolean;
}) {
  const isComputed = status === "computed";
  const scoreColor = isComputed ? scoreBarColor(score) : "#4b5563";

  return (
    <div
      className="rounded-lg border px-2.5 py-2 flex flex-col items-center gap-1 transition-all duration-300"
      style={{
        borderColor: isEmphasized
          ? `${accentColor}60`
          : isComputed
            ? `${accentColor}30`
            : "rgba(255,255,255,0.08)",
        background: isEmphasized
          ? `${accentColor}10`
          : isComputed
            ? `${accentColor}06`
            : "rgba(255,255,255,0.03)",
        boxShadow: isEmphasized ? `0 0 8px ${accentColor}20` : undefined,
      }}
      data-ocid={`coeff-mini-${label.toLowerCase()}`}
    >
      <span
        className={`text-[9px] uppercase tracking-widest font-mono ${isEmphasized ? "" : "text-muted-foreground/60"}`}
        style={isEmphasized ? { color: `${accentColor}cc` } : undefined}
      >
        {label}
      </span>
      {isComputed ? (
        <>
          <span
            className="text-2xl font-bold font-mono leading-none"
            style={{ color: scoreColor }}
          >
            {score}
          </span>
          <div className="w-full h-1 rounded-full bg-muted/40 overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${score}%`, background: scoreColor }}
            />
          </div>
        </>
      ) : (
        <>
          <span className="text-sm font-mono text-muted-foreground/30">—</span>
          {gatingLabel && (
            <div className="flex flex-col items-center gap-0.5">
              <span className="text-[8px] font-mono text-muted-foreground/40 uppercase tracking-wide text-center leading-tight">
                NOT ACTIVE
                <br />
                YET
              </span>
              <span className="text-[7px] font-mono text-muted-foreground/25 uppercase tracking-wide text-center leading-tight">
                {gatingLabel}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── LIVE STATUS ROW ──────────────────────────────────────────────────────────
// ONLY this component reads from heartbeat — updates every 1s.
// All other operator view components use scoring snapshot.

const LiveStatusRow = memo(function LiveStatusRow({
  heartbeat,
}: {
  heartbeat: HeartbeatState;
}) {
  const { liveTickAgeMs, scoreAgeMs, snapshotAgeMs } = heartbeat;

  const liveColor =
    liveTickAgeMs < 20000
      ? "#22c55e"
      : liveTickAgeMs < 120000
        ? "#f59e0b"
        : "#ef4444";
  const liveLabel =
    liveTickAgeMs < 20000
      ? "LIVE"
      : liveTickAgeMs < 120000
        ? "DEGRADED"
        : "STALLED";

  return (
    <div
      className="flex flex-wrap gap-1.5 items-center"
      data-ocid="live-status-row"
    >
      {/* Tick age — heartbeat driven, updates every 1s */}
      <span
        className="flex items-center gap-1.5 text-[11px] data-mono px-2 py-0.5 rounded border"
        style={{
          color: liveColor,
          borderColor: `${liveColor}40`,
          background: `${liveColor}10`,
        }}
      >
        <span
          className={
            liveTickAgeMs < 20000
              ? "inline-block w-1.5 h-1.5 rounded-full animate-pulse"
              : "inline-block w-1.5 h-1.5 rounded-full"
          }
          style={{ background: liveColor }}
        />
        Tick: {formatAgeMs(liveTickAgeMs)} · {liveLabel}
      </span>
      <span className="text-[11px] data-mono text-muted-foreground/60 px-1.5 py-0.5 rounded border border-border/30">
        Score: {formatAgeMs(scoreAgeMs)}
      </span>
      <span className="text-[11px] data-mono text-muted-foreground/50 px-1.5 py-0.5 rounded border border-border/20">
        Snap: {formatAgeMs(snapshotAgeMs)}
      </span>
    </div>
  );
});

// ─── FRESHNESS CHIPS ROW ──────────────────────────────────────────────────────
// Updates on scoring channel (health change), not heartbeat.

const FreshnessChipsRow = memo(function FreshnessChipsRow({
  klines15mHealth,
  klines5mHealth,
  klines1mHealth,
}: {
  klines15mHealth: DataHealthClass;
  klines5mHealth: DataHealthClass;
  klines1mHealth: DataHealthClass;
}) {
  return (
    <div className="flex gap-1.5" data-ocid="freshness-chips-row">
      <FreshnessChip label="15m" health={klines15mHealth} />
      <FreshnessChip label="5m" health={klines5mHealth} />
      <FreshnessChip label="1m" health={klines1mHealth} />
    </div>
  );
});

function FreshnessChip({
  label,
  health,
}: { label: string; health: DataHealthClass }) {
  const dotColor =
    health === "DATA_READY"
      ? "#22c55e"
      : health === "DATA_STALE"
        ? "#f59e0b"
        : "#ef4444";
  const textColor =
    health === "DATA_READY"
      ? "text-green-300"
      : health === "DATA_STALE"
        ? "text-amber-300"
        : "text-red-400";
  const healthLabel =
    health === "DATA_READY"
      ? "fresh"
      : health === "DATA_STALE"
        ? "stale"
        : health === "FETCH_FAILED"
          ? "fail"
          : "—";
  return (
    <span
      className={`flex items-center gap-1 text-[11px] data-mono ${textColor} px-1.5 py-0.5 rounded border`}
      style={{ borderColor: `${dotColor}30`, background: `${dotColor}10` }}
    >
      <span
        className="inline-block w-1.5 h-1.5 rounded-full"
        style={{ background: dotColor }}
      />
      {label} · {healthLabel}
    </span>
  );
}

// ─── WHY-NOW SUMMARY (max 3 lines, grouped as CONTEXT / ACTIVATION / RISK) ───
// Updates on scoring channel only.

const WhyNowSummary = memo(function WhyNowSummary({
  breakdown,
  state,
  blockerReason,
}: {
  breakdown: WhyNowBreakdown | null | undefined;
  state: ReleaseState;
  blockerReason: string | null | undefined;
}) {
  let contextLine = "";
  let activationLine = "";
  let riskLine = "";

  if (state === "ENTRY_NOW") {
    const dominant = breakdown?.dominantSignal ?? "entry signal";
    contextLine = `Entry confirmed — ${dominant}`;
    activationLine = "Live trigger active — all gates cleared";
    riskLine = blockerReason
      ? `Monitor: ${blockerReason}`
      : "No active blockers";
  } else if (state === "ARMED") {
    const confirmed = breakdown?.dominantSignal;
    const weak = breakdown?.weakestLink;
    contextLine = "Setup confirmed — near trigger threshold";
    activationLine = confirmed
      ? `${confirmed} confirmed`
      : "Awaiting 1m trigger confirmation";
    riskLine = weak ? `Weakest: ${weak}` : "Awaiting 1m trigger confirmation";
  } else if (!breakdown) {
    contextLine = "Analysis pending — awaiting klines data";
    activationLine = "";
    riskLine = "";
  } else {
    // CONTEXT line — from context 15m reason (already structural after FIX 2)
    const ctx = breakdown.components.find(
      (c) =>
        c.name.toLowerCase().includes("context") && c.status === "computed",
    );
    if (ctx?.reason) {
      // Use reason as-is — FIX 2 ensures it leads with structural conclusion
      contextLine = ctx.reason;
    } else {
      contextLine = "Trend bias: insufficient 15m data";
    }

    // ACTIVATION line — from accumulation / compression / trigger
    const acc = breakdown.components.find(
      (c) => c.name.toLowerCase().includes("accum") && c.status === "computed",
    );
    const comp = breakdown.components.find(
      (c) =>
        c.name.toLowerCase().includes("compress") && c.status === "computed",
    );
    const trig = breakdown.components.find(
      (c) =>
        c.name.toLowerCase().includes("trigger") && c.status === "computed",
    );
    if (trig && trig.score >= 65) {
      activationLine = `Trigger approaching — ${trig.reason}`;
    } else if (comp && comp.score >= 55) {
      activationLine = `Compression tightening — ${comp.reason}`;
    } else if (acc && acc.score >= 55) {
      activationLine = `Accumulation building — ${acc.reason}`;
    } else if (acc && acc.score >= 30) {
      activationLine = `No activation — ${acc.reason ?? "setup still in early structure phase"}`;
    } else {
      activationLine = "No activation — setup still in early structure phase";
    }

    // RISK line — from blocker, invalidation, reliability
    const inv = breakdown.components.find(
      (c) =>
        c.name.toLowerCase().includes("invalid") && c.status === "computed",
    );
    const rel = breakdown.components.find(
      (c) => c.name.toLowerCase().includes("reliab") && c.status === "computed",
    );
    if (blockerReason) {
      riskLine = `Gating: ${blockerReason}`;
    } else if (rel && rel.score < 60) {
      riskLine = `Risk: reliability low — ${rel.reason}`;
    } else if (inv && inv.score < 40) {
      riskLine =
        "Risk: invalidation zone tight — move may not be worth trading";
    } else {
      riskLine = "Risk: no critical blockers active";
    }
  }

  const lines = [contextLine, activationLine, riskLine].filter(Boolean);

  return (
    <div className="flex flex-col gap-1" data-ocid="why-now-summary">
      {lines.map((line, i) => {
        const cls =
          i === 0
            ? "text-xs data-mono text-blue-300/70 leading-snug"
            : i === 2
              ? "text-xs data-mono text-amber-300/70 leading-snug"
              : "text-xs data-mono text-foreground/60 leading-snug";
        return (
          <p key={`${i}-${line.slice(0, 20)}`} className={cls}>
            {line}
          </p>
        );
      })}
    </div>
  );
});

// ─── OPERATOR VIEW ────────────────────────────────────────────────────────────
// Receives scoring snapshot (Channel B) + heartbeat state (Channel A).
// modeEmphasis is computed from committedState only — stable across coefficient noise.
// Sub-components are wrapped with memo to prevent cascade re-renders.

const OperatorView = memo(function OperatorView({
  snap,
  session,
  heartbeat,
  onToggleAudit,
  auditOpen,
  modeEmphasis,
}: {
  snap: ScoringSnapshot;
  session: SupervisionSession;
  heartbeat: HeartbeatState;
  onToggleAudit: () => void;
  auditOpen: boolean;
  modeEmphasis: "ENTRY" | "HOLD" | "EXIT";
}) {
  const isMacro = snap.lane === "MACRO_CORE";
  const isActive =
    snap.engineState === "ENTRY_NOW" || snap.engineState === "IGNITION";

  return (
    <div className="flex flex-col gap-3">
      {/* Degraded mode banner — uses heartbeat status */}
      <DegradedBanner
        status={heartbeat.sessionStatus}
        liveTickAgeMs={heartbeat.liveTickAgeMs}
      />

      {/* Entry/Ignition banner — conditional, uses heartbeat.now for "active for Xs" */}
      {isActive && (
        <EntryNowBanner
          state={snap.engineState}
          stateSince={session.stateSince}
          now={heartbeat.now}
        />
      )}

      {/* State card — scoring channel, no heartbeat dependency */}
      <StateCard
        state={snap.engineState}
        blockerReason={snap.blockerReason}
        ineligibilityReason={snap.ineligibilityReason}
        stateSince={session.stateSince}
        now={heartbeat.now}
      />

      {/* Coefficient strip — scoring channel + modeEmphasis from committedState */}
      {!isMacro ? (
        <CoeffStrip
          entryCoeff={snap.entryCoefficient}
          entryStatus={snap.entryStatus}
          holdCoeff={snap.holdCoefficient}
          holdStatus={snap.holdStatus}
          exitCoeff={snap.exitCoefficient}
          exitStatus={snap.exitStatus}
          modeEmphasis={modeEmphasis}
        />
      ) : (
        <div className="rounded-lg border border-border/30 bg-card/80 px-3 py-2.5">
          <MacroCoefficientsSection
            macroCoefficients={snap.macroCoefficients}
          />
        </div>
      )}

      {/* Live status row — HEARTBEAT ONLY, ticks every 1s */}
      <LiveStatusRow heartbeat={heartbeat} />

      {/* Freshness chips — scoring channel */}
      <FreshnessChipsRow
        klines15mHealth={snap.klines15mHealth}
        klines5mHealth={snap.klines5mHealth}
        klines1mHealth={snap.klines1mHealth}
      />

      {/* Why-now summary — scoring channel, max 3 lines */}
      {!isMacro && (
        <div
          className="rounded-lg border border-border/20 bg-card/50 px-3 py-2.5"
          data-ocid="why-now-summary-card"
        >
          <div className="text-[9px] uppercase tracking-widest font-mono text-muted-foreground/40 mb-1.5">
            Why Now
          </div>
          <WhyNowSummary
            breakdown={snap.entryBreakdown}
            state={snap.engineState}
            blockerReason={snap.blockerReason}
          />
        </div>
      )}

      {/* Expand audit button */}
      <button
        type="button"
        onClick={onToggleAudit}
        className="w-full flex items-center justify-center gap-2 text-sm data-mono text-muted-foreground hover:text-foreground border border-border/30 rounded-lg py-2.5 transition-colors bg-card/40 hover:bg-card/70"
        data-ocid="audit-toggle-btn"
      >
        {auditOpen ? (
          <>
            <ChevronUp size={14} /> Close Audit View
          </>
        ) : (
          <>
            <ChevronDown size={14} /> Open Audit View
          </>
        )}
      </button>
    </div>
  );
});

// ─── AUDIT VIEW ───────────────────────────────────────────────────────────────
// Secondary, expandable. Updates on scoring channel only (never on heartbeat ticks).
// The now value for age display comes from heartbeat but is not part of the
// scoring memoization — passed as a prop only to age display helpers.

const AuditView = memo(function AuditView({
  snap,
  now,
  onClose,
}: {
  snap: ScoringSnapshot;
  now: number;
  onClose: () => void;
}) {
  const isMacro = snap.lane === "MACRO_CORE";

  return (
    <div
      className="flex flex-col gap-4 border-t border-border/30 pt-4"
      data-ocid="audit-view"
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-[0.2em] font-mono text-muted-foreground/50">
          Audit View
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] data-mono text-muted-foreground/50 hover:text-foreground transition-colors"
          data-ocid="audit-close-btn"
        >
          ✕ Close
        </button>
      </div>

      {/* Entry hero card — full breakdown */}
      {!isMacro && (
        <EntryHeroCard
          entryCoeff={snap.entryCoefficient}
          entryStatus={snap.entryStatus}
          state={snap.engineState}
          blockerReason={snap.blockerReason}
          breakdown={snap.entryBreakdown}
        />
      )}

      {/* Hold coefficient — full breakdown */}
      {!isMacro && (
        <HoldCoefficientCard
          holdCoeff={snap.holdCoefficient}
          holdStatus={snap.holdStatus}
          state={snap.engineState}
          breakdown={snap.holdBreakdown}
        />
      )}

      {/* Exit coefficient — full breakdown */}
      {!isMacro && (
        <ExitCoefficientCard
          exitCoeff={snap.exitCoefficient}
          exitStatus={snap.exitStatus}
          state={snap.engineState}
          breakdown={snap.exitBreakdown}
        />
      )}

      {/* Why Now full analysis */}
      {!isMacro && (
        <WhyNowFullBlock
          breakdown={snap.entryBreakdown}
          blockerReason={snap.blockerReason}
          state={snap.engineState}
        />
      )}

      {/* UIAK Breakdown */}
      <Section title="UIAK Breakdown">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-2xl font-mono font-bold text-foreground">
            {snap.uiakScore.total}
          </span>
          <div className="flex flex-col items-end gap-1">
            <span
              className={`text-xs data-mono px-2 py-0.5 rounded border ${
                snap.uiakScore.band === "STRONG"
                  ? "bg-red-500/20 text-red-300 border-red-500/40"
                  : snap.uiakScore.band === "MODERATE"
                    ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                    : snap.uiakScore.band === "WEAK"
                      ? "bg-muted/30 text-muted-foreground border-border/40"
                      : "bg-muted/20 text-muted-foreground/50 border-border/20"
              }`}
            >
              {snap.uiakScore.band}
            </span>
            {snap.uiakScore.penalty < 0 && (
              <span className="text-[10px] data-mono text-destructive">
                penalty {snap.uiakScore.penalty}
              </span>
            )}
          </div>
        </div>
        <div className="space-y-2">
          {[
            {
              label: "Tradability",
              value: snap.uiakScore.tradability,
              max: 20,
            },
            { label: "Asymmetry", value: snap.uiakScore.asymmetry, max: 20 },
            {
              label: "Accumulation",
              value: snap.uiakScore.accumulation,
              max: 15,
            },
            {
              label: "Compression",
              value: snap.uiakScore.compression,
              max: 15,
            },
            {
              label: "Trigger Proximity",
              value: snap.uiakScore.triggerProximity,
              max: 15,
            },
            { label: "Move Worth", value: snap.uiakScore.moveWorth, max: 10 },
            {
              label: "Data Validity",
              value: snap.uiakScore.dataValidity,
              max: 5,
            },
          ].map(({ label, value, max }) => (
            <div
              key={label}
              className="flex items-center gap-2 text-xs data-mono"
            >
              <span className="text-muted-foreground w-28 shrink-0">
                {label}
              </span>
              <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary/70 rounded-full"
                  style={{ width: `${(value / max) * 100}%` }}
                />
              </div>
              <span className="text-foreground w-10 text-right">
                {value}/{max}
              </span>
            </div>
          ))}
        </div>
      </Section>

      {/* Market Data */}
      <Section title="Market Data">
        <div className="space-y-0.5">
          <DataRow
            label="Price"
            value={
              <span className="font-semibold">
                {snap.price > 0
                  ? `$${snap.price.toLocaleString(undefined, { maximumFractionDigits: 6 })}`
                  : "—"}
              </span>
            }
          />
          <DataRow
            label="24h Change"
            value={
              <span
                className={
                  snap.priceChangePercent24h >= 0
                    ? "text-green-400"
                    : "text-red-400"
                }
              >
                {snap.priceChangePercent24h > 0 ? "+" : ""}
                {snap.priceChangePercent24h.toFixed(2)}%
              </span>
            }
          />
          <DataRow
            label="Volume 24h"
            value={`$${(snap.volume24hUSDT / 1_000_000).toFixed(2)}M`}
          />
          <DataRow
            label="Quote Volume"
            value={`$${(snap.quoteVolume24h / 1_000_000).toFixed(2)}M`}
          />
        </div>
      </Section>

      {/* Data Health */}
      <Section title="Data Health">
        <div className="space-y-1.5">
          {[
            { label: "Ticker", cls: snap.tickerHealth },
            { label: "15m Klines", cls: snap.klines15mHealth },
            { label: "5m Klines", cls: snap.klines5mHealth },
            { label: "1m Klines", cls: snap.klines1mHealth },
          ].map(({ label, cls }) => (
            <div
              key={label}
              className="flex justify-between items-center py-0.5 border-b border-border/20 last:border-0"
            >
              <span className="text-muted-foreground text-xs data-mono">
                {label}
              </span>
              <HealthBadge cls={cls} />
            </div>
          ))}
          <div className="pt-2 space-y-1">
            <DataRow label="Is Stale" value={snap.isStale ? "YES" : "NO"} />
            <DataRow label="computedAt" value={formatTs(snap.computedAt)} />
            <DataRow
              label="Live Tick Age"
              value={formatAgeMs(now - snap.computedAt)}
            />
            <DataRow
              label="Score Age"
              value={
                snap.lastScoredAt ? formatAge(snap.lastScoredAt, now) : "—"
              }
            />
          </div>
        </div>
      </Section>

      {/* Invalidation & Scoring Flags */}
      <Section title="Invalidation & Scoring Flags">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs data-mono">
            <Shield size={12} className="text-muted-foreground" />
            <span className="text-muted-foreground">Rank Position:</span>
            <span className="text-foreground">
              {snap.rankPosition !== null
                ? `#${snap.rankPosition}`
                : "Not ranked"}
            </span>
          </div>
          <DataRow label="Promotion Score" value={snap.promotionScore} />
          <DataRow
            label="Last Scored"
            value={snap.lastScoredAt ? formatAge(snap.lastScoredAt, now) : "—"}
          />
          {snap.invalidationTriggers.length > 0 ? (
            <div className="mt-3">
              <div className="text-[10px] uppercase tracking-wider text-destructive font-mono mb-2">
                Active Invalidation Triggers
              </div>
              <ul className="space-y-1">
                {snap.invalidationTriggers.map((t) => (
                  <li
                    key={t}
                    className="text-xs data-mono text-destructive flex items-start gap-1.5"
                  >
                    <span className="shrink-0">•</span>
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="text-[11px] data-mono text-green-400/70 mt-2">
              ✓ No active invalidation triggers
            </div>
          )}
          <div className="flex gap-3 pt-2">
            <span
              className={`text-[10px] data-mono px-1.5 py-0.5 rounded border ${snap.continuationShelf ? "bg-green-500/15 text-green-300 border-green-500/30" : "bg-muted/20 text-muted-foreground/40 border-border/20"}`}
            >
              {snap.continuationShelf ? "✓" : "✗"} Cont. Shelf
            </span>
            <span
              className={`text-[10px] data-mono px-1.5 py-0.5 rounded border ${snap.exhaustionCluster ? "bg-red-500/15 text-red-300 border-red-500/30" : "bg-muted/20 text-muted-foreground/40 border-border/20"}`}
            >
              {snap.exhaustionCluster ? "✓" : "✗"} Exhaust Cluster
            </span>
            <span
              className={`text-[10px] data-mono px-1.5 py-0.5 rounded border ${snap.blowOffRiskStatus === "computed" && snap.blowOffRisk > 60 ? "bg-red-500/15 text-red-300 border-red-500/30" : "bg-muted/20 text-muted-foreground/40 border-border/20"}`}
            >
              {snap.blowOffRiskStatus === "computed" && snap.blowOffRisk > 60
                ? "⚡"
                : "—"}{" "}
              Blow-Off
            </span>
          </div>
        </div>
      </Section>

      {/* State Transition History — release universe only */}
      {!isMacro && (
        <Section title="State Transition History">
          <StateTransitionHistoryView history={snap.stateTransitionHistory} />
        </Section>
      )}
    </div>
  );
});

// ─── AUDIT SUB-COMPONENTS ────────────────────────────────────────────────────

function Section({
  title,
  children,
}: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-card border border-border rounded p-4">
      <h3 className="text-[10px] uppercase tracking-widest text-muted-foreground font-mono mb-3">
        {title}
      </h3>
      {children}
    </div>
  );
}

function DataRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between items-center text-xs data-mono py-1 border-b border-border/20 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground">{value}</span>
    </div>
  );
}

function NotComputedBlock({
  label,
  reason,
}: { label: string; reason: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-5 gap-1.5">
      <span className="text-[10px] uppercase tracking-widest font-mono text-muted-foreground/30">
        {label}
      </span>
      <span className="text-[10px] data-mono text-muted-foreground/40">
        {reason}
      </span>
    </div>
  );
}

function EntryHeroCard({
  entryCoeff,
  entryStatus,
  state,
  blockerReason,
  breakdown,
}: {
  entryCoeff: number;
  entryStatus: CoefficientComputedStatus;
  state: ReleaseState;
  blockerReason: string | null | undefined;
  breakdown: WhyNowBreakdown | null | undefined;
}) {
  const stateInfo = getStateChipStyle(state);
  const isEntryActive = state === "ENTRY_NOW" || state === "IGNITION";
  const showBlocker =
    !isEntryActive &&
    (blockerReason || (entryStatus === "computed" && entryCoeff >= 60));
  const scoreColor =
    entryCoeff >= 70
      ? "#22c55e"
      : entryCoeff >= 50
        ? "#f59e0b"
        : entryCoeff >= 30
          ? "#f97316"
          : "#ef4444";

  return (
    <div
      className="rounded-xl border p-4"
      style={{
        background: isEntryActive
          ? "rgba(0,255,136,0.04)"
          : "rgba(255,255,255,0.04)",
        borderColor: isEntryActive
          ? "rgba(0,255,136,0.3)"
          : "rgba(255,255,255,0.1)",
      }}
      data-ocid="entry-hero-card"
    >
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[10px] uppercase tracking-[0.2em] font-mono text-muted-foreground/70">
            Entry Coefficient
          </span>
          <span
            className={`inline-flex items-center text-[11px] data-mono px-2 py-0.5 rounded border font-medium w-fit ${stateInfo.cls}`}
          >
            {state.replace(/_/g, " ")}
          </span>
        </div>
        <div className="flex flex-col items-end shrink-0">
          {entryStatus === "not_computed" ? (
            <span className="text-[11px] data-mono text-muted-foreground/40 uppercase tracking-wider">
              NOT COMPUTED
            </span>
          ) : (
            <span
              className="font-bold font-mono leading-none"
              style={{ fontSize: "3.5rem", lineHeight: 1, color: scoreColor }}
            >
              {entryCoeff}
            </span>
          )}
        </div>
      </div>
      {showBlocker && blockerReason && (
        <div
          className="flex items-start gap-2 text-xs data-mono rounded px-2.5 py-2 mb-3"
          style={{
            background: "rgba(245,158,11,0.08)",
            border: "1px solid rgba(245,158,11,0.3)",
          }}
          data-ocid="entry-blocker-bar"
        >
          <AlertTriangle size={11} className="text-amber-400 shrink-0 mt-0.5" />
          <span>
            <span className="text-amber-400/60 mr-1">Gating reason:</span>
            <span className="text-amber-300">{blockerReason}</span>
          </span>
        </div>
      )}
      {showBlocker && !blockerReason && entryCoeff >= 60 && (
        <div
          className="flex items-start gap-2 text-xs data-mono rounded px-2.5 py-2 mb-3"
          style={{
            background: "rgba(245,158,11,0.06)",
            border: "1px solid rgba(245,158,11,0.25)",
          }}
          data-ocid="entry-blocker-bar-inferred"
        >
          <AlertTriangle
            size={11}
            className="text-amber-400/70 shrink-0 mt-0.5"
          />
          <span className="text-amber-400/70">
            Entry threshold not yet cleared — trigger or structure confirmation
            pending
          </span>
        </div>
      )}
      {entryStatus !== "not_computed" && (
        <div className="mb-4">
          <div className="h-2.5 bg-muted/40 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${entryCoeff}%`, background: scoreColor }}
            />
          </div>
          <div className="flex justify-between text-[10px] data-mono text-muted-foreground/40 mt-1">
            <span>0</span>
            <span>50</span>
            <span>100</span>
          </div>
        </div>
      )}
      <div className="border-t border-border/20 mb-3" />
      {!breakdown ? (
        <p className="text-xs data-mono text-muted-foreground/50 py-2 text-center">
          Component breakdown pending — awaiting klines data
        </p>
      ) : (
        <div className="space-y-1.5">
          {breakdown.components.map((c) => (
            <EntryComponentRow
              key={c.name}
              component={c}
              isDominant={c.name === breakdown.dominantSignal}
              isWeakest={c.name === breakdown.weakestLink}
            />
          ))}
        </div>
      )}
      {breakdown && (
        <div className="flex gap-4 mt-3 pt-2 border-t border-border/20 text-[10px] data-mono">
          <span className="text-muted-foreground/50">
            Dominant:{" "}
            <span className="text-green-400/80">
              {breakdown.dominantSignal}
            </span>
          </span>
          <span className="text-muted-foreground/50">
            Weakest:{" "}
            <span className="text-amber-400/80">{breakdown.weakestLink}</span>
          </span>
        </div>
      )}
    </div>
  );
}

function EntryComponentRow({
  component: c,
  isDominant,
  isWeakest,
}: {
  component: EntryComponentScore;
  isDominant: boolean;
  isWeakest: boolean;
}) {
  const isNotComputed =
    c.status === "not_computed" || c.status === "not_applicable";
  const barColor = scoreBarColor(c.score);
  return (
    <div
      className={`rounded px-2.5 py-2 border ${isDominant ? "bg-green-500/5 border-green-500/20" : isWeakest ? "bg-amber-500/5 border-amber-500/15" : "border-border/15 bg-muted/10"}`}
      data-ocid={`entry-row-${c.name.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex flex-col min-w-0">
          <span
            className={`text-xs data-mono font-medium truncate ${isDominant ? "text-green-300" : isWeakest ? "text-amber-400" : "text-foreground/80"}`}
          >
            {c.name}
            {isDominant && (
              <span className="ml-1.5 text-[9px] text-green-500/70 uppercase tracking-wider">
                dominant
              </span>
            )}
            {isWeakest && !isDominant && (
              <span className="ml-1.5 text-[9px] text-amber-500/70 uppercase tracking-wider">
                weakest
              </span>
            )}
          </span>
          {!isNotComputed && c.reason && (
            <span className="text-[10px] data-mono text-muted-foreground/50 truncate mt-0.5">
              {c.reason}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isNotComputed ? (
            <span className="text-[9px] text-muted-foreground/40 uppercase tracking-wider font-mono">
              N/C
            </span>
          ) : (
            <span
              className="text-sm font-bold data-mono w-8 text-right"
              style={{ color: barColor }}
            >
              {c.score}
            </span>
          )}
        </div>
      </div>
      <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
        {isNotComputed ? (
          <div className="h-full w-0" />
        ) : (
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${c.score}%`, background: barColor }}
          />
        )}
      </div>
    </div>
  );
}

function HoldCoefficientCard({
  holdCoeff,
  holdStatus,
  state,
  breakdown,
}: {
  holdCoeff: number;
  holdStatus: CoefficientComputedStatus;
  state: ReleaseState;
  breakdown: HoldBreakdown | null | undefined;
}) {
  const isComputed = holdStatus === "computed";
  const viabilityColor =
    breakdown?.viabilityLabel === "STRONG"
      ? "#22c55e"
      : breakdown?.viabilityLabel === "MODERATE"
        ? "#f59e0b"
        : breakdown?.viabilityLabel === "WEAK"
          ? "#f97316"
          : "#ef4444";
  const scoreColor = isComputed ? scoreBarColor(holdCoeff) : "#6b7280";

  return (
    <div
      className="rounded-xl border border-border/25 bg-card/60 p-4"
      data-ocid="hold-coeff-card"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] uppercase tracking-[0.18em] font-mono text-muted-foreground/60">
            Hold Coefficient
          </span>
          {!isComputed && (
            <span className="text-[10px] data-mono text-muted-foreground/40">
              NOT ACTIVE YET — GATED TO IGNITION+
            </span>
          )}
          {isComputed && breakdown && (
            <span
              className="text-[11px] data-mono font-semibold"
              style={{ color: viabilityColor }}
            >
              {breakdown.viabilityLabel}
            </span>
          )}
        </div>
        <span
          className="text-3xl font-bold font-mono"
          style={{ color: scoreColor }}
        >
          {isComputed ? holdCoeff : "—"}
        </span>
      </div>
      {!isComputed ? (
        <NotComputedBlock
          label="NOT COMPUTED"
          reason={`NOT ACTIVE YET — GATED TO IGNITION+ (current: ${state.replace(/_/g, " ")})`}
        />
      ) : !breakdown ? (
        <p className="text-xs data-mono text-muted-foreground/50 py-2 text-center">
          Hold breakdown pending
        </p>
      ) : (
        <>
          <div className="mb-3">
            <div className="h-2 bg-muted/40 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${holdCoeff}%`, background: scoreColor }}
              />
            </div>
          </div>
          {breakdown.shelfNote && (
            <p className="text-[10px] data-mono text-muted-foreground/60 mb-3 italic">
              {breakdown.shelfNote}
            </p>
          )}
          <div className="border-t border-border/20 mb-3" />
          <div className="space-y-1.5">
            {breakdown.components.map((c) => (
              <HoldComponentRow key={c.name} component={c} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function HoldComponentRow({ component: c }: { component: HoldComponentScore }) {
  const isNotComputed =
    c.status === "not_computed" || c.status === "not_applicable";
  const barColor = scoreBarColor(c.score);
  return (
    <div
      className="rounded px-2.5 py-2 border border-border/15 bg-muted/10"
      data-ocid={`hold-row-${c.name.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex flex-col min-w-0">
          <span className="text-xs data-mono text-foreground/80 truncate">
            {c.name}
          </span>
          {!isNotComputed && c.reason && (
            <span className="text-[10px] data-mono text-muted-foreground/50 truncate mt-0.5">
              {c.reason}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isNotComputed ? (
            <span className="text-[9px] text-muted-foreground/40 uppercase tracking-wider font-mono">
              N/C
            </span>
          ) : (
            <span
              className="text-sm font-bold data-mono w-8 text-right"
              style={{ color: barColor }}
            >
              {c.score}
            </span>
          )}
        </div>
      </div>
      <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
        {isNotComputed ? (
          <div className="h-full w-0" />
        ) : (
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${c.score}%`, background: barColor }}
          />
        )}
      </div>
    </div>
  );
}

function ExitCoefficientCard({
  exitCoeff,
  exitStatus,
  state,
  breakdown,
}: {
  exitCoeff: number;
  exitStatus: CoefficientComputedStatus;
  state: ReleaseState;
  breakdown: ExitBreakdown | null | undefined;
}) {
  const isComputed = exitStatus === "computed";
  const clusterCount = breakdown?.activeClusterCount ?? 0;
  const clusterColor =
    clusterCount >= 3 ? "#ef4444" : clusterCount >= 1 ? "#f59e0b" : "#6b7280";
  const scoreColor = isComputed ? clusterColor : "#6b7280";

  return (
    <div
      className="rounded-xl border border-border/25 bg-card/60 p-4"
      data-ocid="exit-coeff-card"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] uppercase tracking-[0.18em] font-mono text-muted-foreground/60">
            Exit Coefficient
          </span>
          {!isComputed && (
            <span className="text-[10px] data-mono text-muted-foreground/40">
              NOT ACTIVE YET — GATED TO EXPANSION_ACTIVE+
            </span>
          )}
          {isComputed && breakdown && (
            <span
              className="text-[11px] data-mono font-semibold"
              style={{ color: clusterColor }}
            >
              {clusterCount} signal{clusterCount !== 1 ? "s" : ""} active
            </span>
          )}
        </div>
        <span
          className="text-3xl font-bold font-mono"
          style={{ color: scoreColor }}
        >
          {isComputed ? exitCoeff : "—"}
        </span>
      </div>
      {!isComputed ? (
        <NotComputedBlock
          label="NOT COMPUTED"
          reason={`NOT ACTIVE YET — GATED TO EXPANSION_ACTIVE+ (current: ${state.replace(/_/g, " ")})`}
        />
      ) : !breakdown ? (
        <p className="text-xs data-mono text-muted-foreground/50 py-2 text-center">
          Exit breakdown pending
        </p>
      ) : (
        <>
          <div className="mb-3">
            <div className="h-2 bg-muted/40 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${exitCoeff}%`, background: scoreColor }}
              />
            </div>
          </div>
          <div className="flex items-center justify-between mb-3">
            <span
              className="text-[11px] data-mono px-2 py-0.5 rounded border font-semibold"
              style={{
                color: clusterColor,
                borderColor: `${clusterColor}40`,
                background: `${clusterColor}15`,
              }}
            >
              {breakdown.exhaustionClusterTruth}
            </span>
            <span className="text-[10px] data-mono text-muted-foreground/50">
              raw: {breakdown.rawScore} · adj: {breakdown.exitCoefficient}
            </span>
          </div>
          {breakdown.exitPressureExplanation && clusterCount > 0 && (
            <p className="text-[10px] data-mono text-muted-foreground/60 mb-3 italic">
              {breakdown.exitPressureExplanation}
            </p>
          )}
          <div className="border-t border-border/20 mb-3" />
          <div className="space-y-1.5">
            {breakdown.components.map((c) => (
              <ExitComponentRow key={c.name} component={c} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ExitComponentRow({ component: c }: { component: ExitComponentScore }) {
  const isNotComputed =
    c.status === "not_computed" || c.status === "not_applicable";
  const barColor = c.isSignaling
    ? c.score >= 70
      ? "#ef4444"
      : "#f59e0b"
    : "#6b7280";
  return (
    <div
      className={`rounded px-2.5 py-2 border ${c.isSignaling ? "border-red-500/25 bg-red-500/8" : "border-border/15 bg-muted/10"}`}
      data-ocid={`exit-row-${c.name.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex flex-col min-w-0">
          <span
            className={`text-xs data-mono truncate ${c.isSignaling ? "text-red-300" : "text-foreground/70"}`}
          >
            {c.isSignaling && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-400 mr-1.5 align-middle" />
            )}
            {c.name}
          </span>
          {!isNotComputed && c.reason && (
            <span className="text-[10px] data-mono text-muted-foreground/50 truncate mt-0.5">
              {c.reason}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isNotComputed ? (
            <span className="text-[9px] text-muted-foreground/40 uppercase tracking-wider font-mono">
              N/C
            </span>
          ) : (
            <span
              className="text-sm font-bold data-mono w-8 text-right"
              style={{ color: barColor }}
            >
              {c.score}
            </span>
          )}
        </div>
      </div>
      <div className="h-1.5 bg-muted/40 rounded-full overflow-hidden">
        {isNotComputed ? (
          <div className="h-full w-0" />
        ) : (
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${c.score}%`, background: barColor }}
          />
        )}
      </div>
    </div>
  );
}

function WhyNowFullBlock({
  breakdown,
  blockerReason,
  state,
}: {
  breakdown: WhyNowBreakdown | null | undefined;
  blockerReason: string | null | undefined;
  state: ReleaseState;
}) {
  const stateInfo = getStateChipStyle(state);
  const ctx15m = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("context"),
  );
  const accumulation = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("accum"),
  );
  const compression = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("compress"),
  );
  const trigger = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("trigger"),
  );
  const orderflow = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("order"),
  );
  const divergence = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("diverge"),
  );
  const moveWorth = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("move"),
  );
  const invalidation = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("invalid"),
  );
  const reliability = breakdown?.components.find((c) =>
    c.name.toLowerCase().includes("reliab"),
  );

  return (
    <div
      className="rounded-xl border border-border/20 bg-muted/10 p-4"
      data-ocid="why-now-full-block"
    >
      <h4 className="text-[10px] uppercase tracking-[0.2em] font-mono text-muted-foreground/60 mb-4">
        Why Now — Full Analysis
      </h4>
      {!breakdown ? (
        <p className="text-xs data-mono text-muted-foreground/40 text-center py-3">
          Analysis pending — awaiting klines data
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <WhyNowSection
            title="Context"
            color="text-blue-400/70"
            lines={
              [
                ctx15m?.reason || "15m context analysis pending",
                accumulation?.reason,
              ].filter(Boolean) as string[]
            }
          />
          <WhyNowSection
            title="Activation"
            color="text-amber-400/70"
            lines={
              [
                compression?.reason || "5m compression analysis pending",
                trigger?.reason,
              ].filter(Boolean) as string[]
            }
          />
          <WhyNowSection
            title="Quality"
            color="text-green-400/70"
            lines={
              [
                orderflow?.reason || "Orderflow analysis pending",
                moveWorth?.reason,
                divergence?.reason,
              ].filter(Boolean) as string[]
            }
          />
          <WhyNowSection
            title="Risk"
            color="text-red-400/70"
            lines={
              [
                invalidation?.reason || "Invalidation level pending",
                reliability?.reason,
                blockerReason ? `Gating: ${blockerReason}` : null,
              ].filter(Boolean) as string[]
            }
          />
        </div>
      )}
      <div className="flex items-center gap-2 mt-4 pt-3 border-t border-border/20">
        <span className="text-[10px] data-mono text-muted-foreground/40">
          Current state:
        </span>
        <span
          className={`text-[11px] data-mono px-1.5 py-0.5 rounded border ${stateInfo.cls}`}
        >
          {state.replace(/_/g, " ")}
        </span>
        <span className="text-[10px] data-mono text-muted-foreground/50">
          — {stateInfo.label}
        </span>
      </div>
    </div>
  );
}

function WhyNowSection({
  title,
  color,
  lines,
}: { title: string; color: string; lines: string[] }) {
  return (
    <div className="rounded-lg bg-card/50 border border-border/15 p-3">
      <div
        className={`text-[9px] uppercase tracking-widest font-mono mb-2 ${color}`}
      >
        {title}
      </div>
      <div className="space-y-1">
        {lines.length === 0 ? (
          <p className="text-[10px] data-mono text-muted-foreground/30">
            Pending
          </p>
        ) : (
          lines.map((line) => (
            <p
              key={line}
              className="text-[11px] data-mono text-foreground/70 leading-snug"
            >
              {line}
            </p>
          ))
        )}
      </div>
    </div>
  );
}

function StateTransitionHistoryView({
  history,
}: { history: StateTransitionRecord[] | undefined }) {
  const records = (history ?? []).slice(0, 10);
  if (records.length === 0) {
    return (
      <p className="text-xs data-mono text-muted-foreground/50 py-2">
        No state changes recorded yet
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <div className="flex gap-2 text-[9px] data-mono text-muted-foreground/40 uppercase tracking-wider pb-1 border-b border-border/20">
        <span className="w-16 shrink-0">Time</span>
        <span className="flex-1">Transition</span>
        <span className="w-8 shrink-0 text-right">Coeff</span>
      </div>
      {records.map((rec, i) => {
        const isUp = [
          "BUILDING",
          "COMPRESSING",
          "ACCUMULATING",
          "LOADED",
          "ARMED",
          "ENTRY_NOW",
          "IGNITION",
          "EXPANSION_ACTIVE",
          "CONTINUATION_BUILD",
          "SECONDARY_IGNITION",
          "PARABOLIC",
        ].includes(rec.toState);
        const isDown = [
          "EXIT_PRESSURE",
          "EXIT_NOW",
          "EXHAUST_RISK",
          "BLOW_OFF_RISK",
          "INVALIDATED",
        ].includes(rec.toState);
        return (
          <div
            key={`${rec.timestamp}-${i}`}
            className="flex gap-2 text-[10px] data-mono border-b border-border/15 pb-1 last:border-0"
          >
            <span className="text-muted-foreground/60 w-16 shrink-0">
              {rec.timestamp.slice(11, 19)} UTC
            </span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-muted-foreground/70">
                  {rec.fromState.replace(/_/g, " ")}
                </span>
                <span className="text-muted-foreground/40">→</span>
                <span
                  className={
                    isUp
                      ? "text-green-400/80 font-medium"
                      : isDown
                        ? "text-red-400/80 font-medium"
                        : "text-foreground/70"
                  }
                >
                  {rec.toState.replace(/_/g, " ")}
                </span>
              </div>
              {rec.triggerReason && (
                <p className="text-[9px] text-muted-foreground/40 truncate mt-0.5">
                  {rec.triggerReason}
                </p>
              )}
            </div>
            <span className="text-primary/70 w-8 shrink-0 text-right">
              {rec.entryCoefficient > 0 ? rec.entryCoefficient : "—"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function MacroCoeffBar({
  label,
  value,
  color,
}: { label: string; value: number; color: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between text-xs data-mono">
        <span className="text-muted-foreground">{label}</span>
        <span className="text-foreground font-semibold">{value}</span>
      </div>
      <div className="h-2 bg-muted rounded-full overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${Math.min(100, value)}%`, background: color }}
        />
      </div>
    </div>
  );
}

function MacroCoefficientsSection({
  macroCoefficients,
}: { macroCoefficients: MacroCoefficients | undefined }) {
  if (!macroCoefficients) {
    return (
      <p className="text-xs data-mono text-muted-foreground/60 py-2">
        Macro coefficients not yet available — awaiting first klines batch
      </p>
    );
  }
  const macroStateLabel = getMacroStateLabel(macroCoefficients.macroState);
  return (
    <div className="space-y-3">
      <div className="text-[10px] data-mono text-muted-foreground/60 uppercase tracking-wider pb-1 border-b border-border/20">
        Macro Regime State: {macroStateLabel}
      </div>
      <MacroCoeffBar
        label="Macro Permission"
        value={macroCoefficients.macroPermission}
        color="oklch(0.72 0.2 145)"
      />
      <MacroCoeffBar
        label="Regime Strength"
        value={macroCoefficients.regimeStrength}
        color="oklch(0.75 0.18 88)"
      />
      <MacroCoeffBar
        label="Release Bias"
        value={macroCoefficients.releaseBias}
        color="oklch(0.65 0.2 280)"
      />
      <MacroCoeffBar
        label="Compression Bias"
        value={macroCoefficients.compressionBias}
        color="oklch(0.6 0.19 22)"
      />
      <p className="text-[10px] data-mono text-muted-foreground/40 pt-1">
        Release entry/hold/continuation/exit/blowOff coefficients do not apply
        to macro assets
      </p>
    </div>
  );
}

// ─── NO DATA VIEW ─────────────────────────────────────────────────────────────

function NoDataView({
  symbol,
  sessionStatus,
  onBack,
}: { symbol: string; sessionStatus: string; onBack: () => void }) {
  const isWaiting = sessionStatus === "NO_DATA";
  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 p-8">
      <Activity size={32} className="text-muted-foreground" />
      <p className="text-muted-foreground data-mono text-sm text-center">
        Symbol <span className="text-foreground font-semibold">{symbol}</span>{" "}
        {isWaiting
          ? "— waiting for first data..."
          : "not found — may have been excluded"}
      </p>
      {isWaiting && (
        <p className="text-[11px] data-mono text-muted-foreground/50">
          Session is active — will update automatically
        </p>
      )}
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-2 text-primary text-sm hover:underline"
        data-ocid="back-btn-notfound"
      >
        <ArrowLeft size={14} />
        Back to dashboard
      </button>
    </div>
  );
}

// ─── SYMBOL DETAIL — TOP-LEVEL COMPONENT ─────────────────────────────────────

export function SymbolDetail() {
  const { symbol } = useParams({ from: "/symbol/$symbol" });
  const navigate = useNavigate();
  const [auditOpen, setAuditOpen] = useState(false);

  // ── Channel A: heartbeat session (1s tick, never freezes) ────────────────────
  const { session, heartbeat } = useSupervisedSession(symbol);

  // ── Channel B: scoring snapshot (updates only on real canonical changes) ──────
  const snap = useSymbolSnapshot(symbol);

  // ── Stabilized mode emphasis ─────────────────────────────────────────────────
  // Derived from committedState only — never from coefficient numerical values.
  // Changes only when state crosses the pre-entry → hold → exit semantic boundaries.
  // This prevents Entry/Hold/Exit visual emphasis from flickering on score noise.
  const committedState = snap?.engineState ?? "IDLE";
  const modeEmphasis = useMemo((): "ENTRY" | "HOLD" | "EXIT" => {
    const holdStates: ReleaseState[] = [
      "IGNITION",
      "EXPANSION_ACTIVE",
      "CONTINUATION_BUILD",
      "SECONDARY_IGNITION",
      "PARABOLIC",
    ];
    const exitStates: ReleaseState[] = [
      "BLOW_OFF_RISK",
      "EXHAUST_RISK",
      "EXIT_PRESSURE",
      "EXIT_NOW",
    ];
    if (exitStates.includes(committedState)) return "EXIT";
    if (holdStates.includes(committedState)) return "HOLD";
    return "ENTRY";
  }, [committedState]);

  // ── Stable audit toggle callback ─────────────────────────────────────────────
  // useCallback prevents unnecessary re-renders of OperatorView on parent state change
  const handleToggleAudit = useCallback(() => {
    setAuditOpen((v) => !v);
  }, []);
  const handleCloseAudit = useCallback(() => {
    setAuditOpen(false);
  }, []);

  // Symbol not yet in store — show waiting screen but session remains active
  if (!snap) {
    return (
      <NoDataView
        symbol={symbol}
        sessionStatus={heartbeat.sessionStatus}
        onBack={() => navigate({ to: "/" })}
      />
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* ── STICKY HEADER BAR ──────────────────────────────────────────────── */}
      <div
        className="bg-card border-b border-border px-3 py-2.5 flex items-center gap-2 sticky top-0 z-10"
        data-ocid="symbol-header"
      >
        <button
          type="button"
          onClick={() => navigate({ to: "/" })}
          className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors text-sm shrink-0"
          data-ocid="back-btn"
        >
          <ArrowLeft size={15} />
        </button>
        <div className="w-px h-4 bg-border" />
        <span className="font-mono text-base font-bold text-foreground">
          {snap.symbol}
        </span>
        <LaneBadge lane={snap.lane} />
        <TierBadge tier={snap.tier} />
        {snap.reliabilityWarning && (
          <span className="text-[10px] data-mono text-amber-400 flex items-center gap-1">
            <AlertTriangle size={10} />
            {snap.reliabilityWarning}
          </span>
        )}
        {/* Session status pill — heartbeat driven, far right */}
        <SessionStatusPill
          status={heartbeat.sessionStatus}
          liveTickAgeMs={heartbeat.liveTickAgeMs}
        />
      </div>

      {/* ── OPERATOR VIEW ────────────────────────────────────────────────────── */}
      <div className="p-3 flex flex-col gap-3 max-w-2xl mx-auto">
        <OperatorView
          snap={snap}
          session={session}
          heartbeat={heartbeat}
          onToggleAudit={handleToggleAudit}
          auditOpen={auditOpen}
          modeEmphasis={modeEmphasis}
        />

        {/* ── AUDIT VIEW (secondary, expandable) ───────────────────────────── */}
        {auditOpen && (
          <AuditView
            snap={snap}
            now={heartbeat.now}
            onClose={handleCloseAudit}
          />
        )}
      </div>
    </div>
  );
}
