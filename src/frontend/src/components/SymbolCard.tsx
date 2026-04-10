// ─── SYMBOL CARD ─────────────────────────────────────────────────────────────
// Core display unit for a canonical symbol snapshot.
// Shows: symbol, health dot, UIAK gauge, state badge, price, 24h%, last updated.
// Respects canonical truth flags: isRevalidating, frozenCanonical, dataTruth.isStale

import { AlertTriangle } from "lucide-react";
import { computeBlocker } from "../engine/action-manager";
import type { CanonicalSymbolSnapshot } from "../types/d512";

interface SymbolCardProps {
  snap: CanonicalSymbolSnapshot;
  onClick?: () => void;
  rank?: number;
}

// ─── UIAK GAUGE ──────────────────────────────────────────────────────────────

function UIAKGauge({ score }: { score: number }) {
  const radius = 36;
  const cx = 50;
  const cy = 50;
  const startAngle = -180;
  const endAngle = 0;
  const sweepAngle = (score / 100) * 180;

  function polarToCartesian(angle: number, r: number) {
    const a = ((angle - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }

  function describeArc(start: number, end: number, r: number) {
    const s = polarToCartesian(start, r);
    const e = polarToCartesian(end, r);
    const largeArc = end - start > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${largeArc} 1 ${e.x} ${e.y}`;
  }

  const color =
    score >= 80
      ? "oklch(0.6 0.19 22)"
      : score >= 60
        ? "oklch(0.75 0.18 88)"
        : score >= 40
          ? "oklch(0.72 0.2 145)"
          : "oklch(0.52 0.02 0)";

  return (
    <div className="relative flex items-center justify-center">
      <svg
        viewBox="0 0 100 55"
        className="w-28 h-16"
        aria-hidden="true"
        role="img"
      >
        <title>UIAK score gauge</title>
        <path
          d={describeArc(startAngle, endAngle, radius)}
          fill="none"
          stroke="oklch(0.25 0 0)"
          strokeWidth="6"
          strokeLinecap="round"
        />
        {score > 0 && (
          <path
            d={describeArc(startAngle, startAngle + sweepAngle, radius)}
            fill="none"
            stroke={color}
            strokeWidth="6"
            strokeLinecap="round"
          />
        )}
        <text
          x={cx}
          y={48}
          textAnchor="middle"
          fontSize="18"
          fontWeight="700"
          fontFamily="var(--font-mono)"
          fill="oklch(0.96 0 0)"
        >
          {score}
        </text>
        <text
          x="10"
          y="54"
          fontSize="7"
          fill="oklch(0.52 0 0)"
          fontFamily="var(--font-mono)"
        >
          0
        </text>
        <text
          x="84"
          y="54"
          fontSize="7"
          fill="oklch(0.52 0 0)"
          fontFamily="var(--font-mono)"
        >
          100
        </text>
      </svg>
    </div>
  );
}

// ─── STATE BADGE ─────────────────────────────────────────────────────────────

function StateBadge({ state, frozen }: { state: string; frozen?: boolean }) {
  const isUrgent = state === "ENTRY_NOW" || state === "IGNITION";
  const isHot = state === "ARMED" || state === "LOADED";

  return (
    <span
      className={[
        "status-badge text-[10px]",
        isUrgent ? "status-entry-now pulse-urgent" : "",
        isHot && !isUrgent
          ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
          : "",
        !isUrgent && !isHot ? "status-idle" : "",
        frozen ? "ring-1 ring-amber-500/40" : "",
      ].join(" ")}
    >
      {state.replace(/_/g, " ")}
      {frozen && <span className="ml-1 text-[8px] opacity-60">❄</span>}
    </span>
  );
}

// ─── CANONICAL TRUTH BADGES ───────────────────────────────────────────────────

function CanonicalTruthBadges({
  isRevalidating,
  frozenCanonical,
  isStale,
}: {
  isRevalidating: boolean;
  frozenCanonical: boolean;
  isStale: boolean;
}) {
  if (isRevalidating) {
    return (
      <span
        className="text-[9px] data-mono px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-500/40 animate-pulse"
        title="Waiting for deeper recompute — showing last known good state"
      >
        REVALIDATING
      </span>
    );
  }
  if (frozenCanonical && isStale) {
    return (
      <span
        className="text-[9px] data-mono px-1.5 py-0.5 rounded border bg-muted/30 text-muted-foreground border-border/40"
        title="Canonical state frozen, data stale — verifying"
      >
        STALE / VERIFYING
      </span>
    );
  }
  if (frozenCanonical) {
    return (
      <span
        className="text-[9px] data-mono px-1.5 py-0.5 rounded border bg-primary/10 text-primary/70 border-primary/30"
        title="Canonical state frozen pending full recompute"
      >
        VERIFYING
      </span>
    );
  }
  if (isStale) {
    return (
      <span
        className="text-[9px] data-mono px-1.5 py-0.5 rounded border bg-muted/20 text-muted-foreground/60 border-border/30"
        title="Data stale"
      >
        STALE
      </span>
    );
  }
  return null;
}

// ─── ENGINE PARTIAL BADGE ─────────────────────────────────────────────────────
// Shown when 3+ coefficients have status='not_computed'.
// Communicates that the entry engine is only partially implemented.

function EnginePartialBadge({ snap }: { snap: CanonicalSymbolSnapshot }) {
  const c = snap.scoringTruth.coefficients;
  const notComputedCount = [
    c.entryStatus,
    c.holdStatus,
    c.continuationStatus,
    c.exitStatus,
    c.blowOffRiskStatus,
  ].filter((s) => s === "not_computed").length;

  if (notComputedCount < 3) return null;

  return (
    <div
      className="flex items-center gap-1 text-[9px] data-mono px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-400/80"
      title="Entry engine is partially implemented — only EntryCoefficient is live. Hold / Continuation / Exit / BlowOff are not yet computed."
    >
      <AlertTriangle size={9} />
      <span>Engine partial — Hold/Cont/Exit/BlowOff not computed</span>
    </div>
  );
}

// ─── BLOCKER ROW ─────────────────────────────────────────────────────────────
// Prominent amber when state=IDLE and EntryCoeff >= 40 (spec: >= 40).
// Subdued gray when EntryCoeff < 40.
// Uses computeBlocker() which NEVER returns null for IDLE state.

function BlockerRow({ snap }: { snap: CanonicalSymbolSnapshot }) {
  const { engineTruth, scoringTruth } = snap;
  if (engineTruth.releaseState !== "IDLE") return null;

  const entryCoeff = scoringTruth.coefficients.entry;
  const entryIsComputed = scoringTruth.coefficients.entryStatus === "computed";
  // computeBlocker never returns null for IDLE state
  const blocker = computeBlocker(snap);

  if (!blocker) return null;

  const isProminent = entryIsComputed && entryCoeff >= 40;

  return isProminent ? (
    <div
      className="flex items-start gap-1.5 px-2 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 text-[10px] data-mono"
      title={`Blocker: ${blocker}. EntryCoefficient=${entryCoeff} but state is still IDLE.`}
    >
      <AlertTriangle size={10} className="shrink-0 mt-0.5" />
      <span className="break-words min-w-0">{blocker}</span>
    </div>
  ) : (
    <div className="text-[10px] data-mono text-muted-foreground/50 truncate">
      ⊘ {blocker}
    </div>
  );
}

// ─── SYMBOL CARD ─────────────────────────────────────────────────────────────

export function SymbolCard({ snap, onClick, rank }: SymbolCardProps) {
  const {
    identity,
    market,
    engineTruth,
    scoringTruth,
    presentationTruth,
    dataTruth,
    isRevalidating,
    frozenCanonical,
  } = snap;

  const pct24h = market.priceChangePercent24h;
  const pctColor =
    pct24h > 0
      ? "text-[oklch(var(--health-ready))]"
      : pct24h < 0
        ? "text-destructive"
        : "text-muted-foreground";

  const dotClass =
    presentationTruth.healthDotColor === "green"
      ? "health-ready"
      : presentationTruth.healthDotColor === "yellow"
        ? "health-degraded"
        : presentationTruth.healthDotColor === "red"
          ? "health-failed"
          : "bg-muted-foreground/40";

  const lastUpdated = dataTruth.lastFetchedAt
    ? `${new Date(dataTruth.lastFetchedAt).toISOString().slice(11, 19)} UTC`
    : "—";

  return (
    <button
      type="button"
      onClick={onClick}
      className="bg-card border border-border rounded p-3 flex flex-col gap-2 hover:border-primary/50 hover:bg-card/80 transition-all duration-150 text-left cursor-pointer shadow-card-dark group"
      data-ocid={`symbol-card-${identity.symbol}`}
    >
      {/* Header row */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2 min-w-0">
          {rank !== undefined && (
            <span className="text-[10px] data-mono text-muted-foreground shrink-0">
              #{rank}
            </span>
          )}
          <span className="font-mono text-sm font-semibold text-foreground truncate">
            {identity.symbol}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {identity.lane === "MACRO_CORE" && (
            <span className="text-[9px] uppercase tracking-wider text-muted-foreground border border-border/40 rounded px-1">
              MACRO
            </span>
          )}
          <div className={`health-dot ${dotClass}`} />
        </div>
      </div>

      {/* Canonical truth badges */}
      {(isRevalidating || frozenCanonical || dataTruth.isStale) && (
        <div className="flex justify-center">
          <CanonicalTruthBadges
            isRevalidating={isRevalidating}
            frozenCanonical={frozenCanonical}
            isStale={dataTruth.isStale}
          />
        </div>
      )}

      {/* UIAK Gauge */}
      <UIAKGauge score={scoringTruth.uiak.total} />

      {/* State badge */}
      <div className="flex justify-center">
        {engineTruth.releaseState !== "IDLE" ? (
          <StateBadge
            state={engineTruth.releaseState}
            frozen={frozenCanonical}
          />
        ) : (
          <span className="status-badge status-idle text-[10px]">IDLE</span>
        )}
      </div>

      {/* Engine partial badge — near coefficient row */}
      <EnginePartialBadge snap={snap} />

      {/* Blocker — prominent when EntryCoeff >= 50 + IDLE */}
      <BlockerRow snap={snap} />

      {/* Price + change */}
      <div className="flex items-center justify-between text-xs data-mono">
        <span className="text-muted-foreground truncate">
          {market.price > 0
            ? `$${market.price.toLocaleString(undefined, { maximumFractionDigits: 5 })}`
            : "—"}
        </span>
        <span className={pctColor}>
          {pct24h !== 0 ? `${pct24h > 0 ? "+" : ""}${pct24h.toFixed(2)}%` : ""}
        </span>
      </div>

      {/* Last updated */}
      <div className="text-[10px] data-mono text-muted-foreground/50 truncate">
        Last updated: {lastUpdated}
      </div>
    </button>
  );
}
