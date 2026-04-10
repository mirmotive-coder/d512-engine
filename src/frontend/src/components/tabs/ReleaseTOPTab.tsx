// ─── RELEASE TOP TAB ─────────────────────────────────────────────────────────
// Top 5 release universe symbols ranked by UIAK.
// Canonical truth: state shown is always from engineTruth (frozen canonical if needed).
// Cards show REVALIDATING / STALE / VERIFYING badges based on snapshot integrity flags.

import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Clock, Shield } from "lucide-react";
import { computeBlocker } from "../../engine/action-manager";
import { useEngineStore } from "../../store/engine";
import type {
  CanonicalSymbolSnapshot,
  CoefficientComputedStatus,
} from "../../types/d512";

// Generation lag threshold: if snapshot generation is 2+ behind current, mark STALE
const GENERATION_LAG_THRESHOLD = 2;

// ─── STATE CARD STYLING ───────────────────────────────────────────────────────

function getCardBorderClass(snap: CanonicalSymbolSnapshot): string {
  if (snap.isRevalidating || snap.frozenCanonical) {
    return "border-amber-500/30 shadow-[0_0_6px_oklch(0.75_0.18_88/0.15)]";
  }
  const state = snap.engineTruth.releaseState;
  if (state === "ENTRY_NOW")
    return "border-red-500 shadow-[0_0_12px_oklch(0.6_0.19_22/0.35)]";
  if (state === "ARMED" || state === "LOADED")
    return "border-amber-500/70 shadow-[0_0_8px_oklch(0.75_0.18_88/0.25)]";
  if (
    state === "IGNITION" ||
    state === "EXPANSION_ACTIVE" ||
    state === "SECONDARY_IGNITION"
  )
    return "border-green-500/60 shadow-[0_0_8px_oklch(0.72_0.2_145/0.2)]";
  if (state === "CONTINUATION_BUILD") return "border-teal-500/60";
  if (
    state === "EXHAUST_RISK" ||
    state === "EXIT_PRESSURE" ||
    state === "EXIT_NOW" ||
    state === "BLOW_OFF_RISK"
  )
    return "border-purple-500/50 shadow-[0_0_8px_oklch(0.65_0.2_280/0.2)]";
  if (state === "INVALIDATED") return "border-border/30 opacity-50";
  return "border-border";
}

// ─── CONTEXT METADATA ROW ────────────────────────────────────────────────────
// Shows Lane / Tier / Maturity as orthogonal context above the canonical state.
// Definition:
//   Lane     = which universe pool the symbol belongs to
//   Tier     = processing priority / data freshness priority
//   Maturity = data readiness model (MATURE = 15m/5m/1m; EARLY = only 5m/1m)

function ContextMetadataRow({ snap }: { snap: CanonicalSymbolSnapshot }) {
  const { identity, engineTruth } = snap;

  const laneLabel =
    identity.lane === "RELEASE_UNIVERSE"
      ? "RELEASE UNIVERSE"
      : identity.lane === "MACRO_CORE"
        ? "MACRO CORE"
        : "EXCLUDED";

  const tierLabel = engineTruth.tier;

  const maturityLabel = identity.tfMode === "MATURE" ? "MATURE" : "EARLY";

  const maturityTitle =
    identity.tfMode === "MATURE"
      ? "MATURE — all timeframes available (15m / 5m / 1m)"
      : "EARLY LISTING — limited history, only 5m / 1m available";

  const tierColor =
    engineTruth.tier === "CRITICAL"
      ? "text-red-400"
      : engineTruth.tier === "HOT"
        ? "text-amber-400"
        : engineTruth.tier === "WARM"
          ? "text-blue-400"
          : "text-muted-foreground/50";

  return (
    <div className="flex items-center gap-1 flex-wrap text-[9px] data-mono">
      {/* Lane */}
      <span
        className="px-1 py-0.5 rounded border border-border/30 bg-muted/10 text-muted-foreground/60"
        title="Lane: which universe pool this symbol belongs to"
      >
        {laneLabel}
      </span>
      <span className="text-muted-foreground/20">·</span>
      {/* Tier */}
      <span
        className={`px-1 py-0.5 rounded border border-border/20 bg-muted/10 ${tierColor}`}
        title={`Tier: current processing priority — ${tierLabel}`}
      >
        {tierLabel}
      </span>
      <span className="text-muted-foreground/20">·</span>
      {/* Maturity */}
      <span
        className={`px-1 py-0.5 rounded border border-border/20 ${
          identity.tfMode === "MATURE"
            ? "bg-green-500/10 text-green-400/70 border-green-500/20"
            : "bg-amber-500/10 text-amber-400/70 border-amber-500/20"
        }`}
        title={maturityTitle}
      >
        {maturityLabel}
      </span>
    </div>
  );
}

// ─── STATE CHIP ──────────────────────────────────────────────────────────────

function StateChip({
  state,
  frozen,
}: {
  state: CanonicalSymbolSnapshot["engineTruth"]["releaseState"];
  frozen?: boolean;
}) {
  const isEntry = state === "ENTRY_NOW";
  const isHot = state === "ARMED" || state === "LOADED";
  const isActive =
    state === "IGNITION" ||
    state === "EXPANSION_ACTIVE" ||
    state === "CONTINUATION_BUILD" ||
    state === "SECONDARY_IGNITION";
  const isExit =
    state === "EXHAUST_RISK" ||
    state === "EXIT_PRESSURE" ||
    state === "EXIT_NOW" ||
    state === "BLOW_OFF_RISK";
  const isInvalid = state === "INVALIDATED";

  const cls = isEntry
    ? "status-badge status-entry-now pulse-urgent"
    : isHot
      ? "status-badge bg-amber-500/20 text-amber-300 border border-amber-500/40"
      : isActive
        ? "status-badge bg-green-500/20 text-green-300 border border-green-500/40"
        : isExit
          ? "status-badge bg-purple-500/20 text-purple-300 border border-purple-500/40"
          : isInvalid
            ? "status-badge bg-muted/30 text-muted-foreground/50 border border-border/20 line-through"
            : "status-badge status-idle";

  return (
    <span className={`${cls} text-[10px]`}>
      {state.replace(/_/g, " ")}
      {frozen && <span className="ml-1 text-[8px] opacity-60">❄</span>}
    </span>
  );
}

// ─── STATE SINCE LABEL ────────────────────────────────────────────────────────
// Only shows elapsed time after a real hysteresis-confirmed transition.
// Before that, shows "initial" to avoid misleading short timestamps.

function StateSinceLabel({
  lastStateTransition,
  initialStateCommitted,
}: {
  lastStateTransition: number | null;
  initialStateCommitted: boolean;
}) {
  if (!initialStateCommitted || lastStateTransition === null) {
    return (
      <span
        className="text-[9px] data-mono text-muted-foreground/40"
        title="No confirmed state transition yet — state is at engine boot default"
      >
        initial
      </span>
    );
  }

  const elapsedMs = Date.now() - lastStateTransition;
  const elapsedSec = Math.floor(elapsedMs / 1000);

  let label: string;
  if (elapsedSec < 60) label = `${elapsedSec}s ago`;
  else if (elapsedSec < 3600) label = `${Math.floor(elapsedSec / 60)}m ago`;
  else label = `${Math.floor(elapsedSec / 3600)}h ago`;

  return (
    <span className="text-[9px] data-mono text-muted-foreground/50">
      {label}
    </span>
  );
}

// ─── CANONICAL TRUTH INDICATOR ────────────────────────────────────────────────

function CanonicalTruthIndicator({
  isRevalidating,
  frozenCanonical,
  isStale,
  generationLag,
}: {
  isRevalidating: boolean;
  frozenCanonical: boolean;
  isStale: boolean;
  generationLag: number;
}) {
  if (isRevalidating) {
    return (
      <span
        className="text-[9px] data-mono px-1 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 animate-pulse shrink-0"
        title="Waiting for deeper recompute — showing last known good state"
      >
        REVALIDATING
      </span>
    );
  }
  if (frozenCanonical && isStale) {
    return (
      <span
        className="text-[9px] data-mono px-1 py-0.5 rounded bg-muted/30 text-muted-foreground border-border/40 border shrink-0"
        title="Canonical state frozen, data stale"
      >
        STALE / VERIFYING
      </span>
    );
  }
  if (frozenCanonical) {
    return (
      <span
        className="text-[9px] data-mono px-1 py-0.5 rounded bg-primary/10 text-primary/70 border-primary/30 border shrink-0"
        title="Verifying canonical state"
      >
        VERIFYING
      </span>
    );
  }
  if (generationLag >= GENERATION_LAG_THRESHOLD) {
    return (
      <span
        className="text-[9px] data-mono px-1 py-0.5 rounded bg-muted/20 text-muted-foreground/50 border-border/30 border shrink-0"
        title={`Snapshot is ${generationLag} generations behind current`}
      >
        STALE
      </span>
    );
  }
  return null;
}

// ─── UIAK MINI GAUGE ─────────────────────────────────────────────────────────

function UIAKGaugeMini({ score }: { score: number }) {
  const radius = 36;
  const cx = 50;
  const cy = 50;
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
    <svg viewBox="0 0 100 55" className="w-28 h-16" aria-hidden="true">
      <title>UIAK score gauge</title>
      <path
        d={describeArc(-180, 0, radius)}
        fill="none"
        stroke="oklch(0.22 0 0)"
        strokeWidth="6"
        strokeLinecap="round"
      />
      {score > 0 && (
        <path
          d={describeArc(-180, -180 + sweepAngle, radius)}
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
  );
}

// ─── COEFFICIENT CHIP ─────────────────────────────────────────────────────────
// status='not_applicable' → do not render chip (semantically irrelevant)
// status='not_computed'   → render muted chip with dash (gate not yet cleared)
// status='computed'       → normal colored chip with numeric value

function CoeffChip({
  label,
  value,
  type,
  status,
}: {
  label: string;
  value: number;
  type: "entry" | "hold";
  status?: CoefficientComputedStatus;
}) {
  if (status === "not_applicable") return null;

  if (status === "not_computed") {
    return (
      <span
        className="text-[10px] data-mono px-1.5 py-0.5 rounded border bg-muted/20 text-muted-foreground/40 border-border/20"
        title={`${label} — not yet computed (gate condition not met)`}
      >
        {label} –
      </span>
    );
  }

  const color =
    value >= 75
      ? type === "entry"
        ? "bg-red-500/20 text-red-300 border-red-500/40"
        : "bg-green-500/20 text-green-300 border-green-500/40"
      : value >= 50
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : "bg-muted/30 text-muted-foreground border-border/40";

  return (
    <span
      className={`text-[10px] data-mono px-1.5 py-0.5 rounded border ${color}`}
    >
      {label} {value}
    </span>
  );
}

// ─── ENGINE PARTIAL BADGE ─────────────────────────────────────────────────────
// Shown when 3+ coefficients have status='not_computed'.
// Communicates that the entry engine is only partially implemented — honest signal.

function EnginePartialBadge({ snap }: { snap: CanonicalSymbolSnapshot }) {
  const c = snap.scoringTruth.coefficients;
  // not_applicable means the lane doesn't use those coefficients — don't count them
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
// When state=IDLE and EntryCoefficient >= 40 (spec: >= 40), the blocker must be
// visually prominent with amber emphasis.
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
      title={`Blocker: ${blocker}. EntryCoefficient=${entryCoeff} is near or at entry territory but state is still IDLE — this explains why.`}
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

// ─── HYSTERESIS INDICATOR ────────────────────────────────────────────────────

function HysteresisLabel({ rankPosition }: { rankPosition: number | null }) {
  if (rankPosition === null) return null;
  return (
    <span className="text-[10px] data-mono text-muted-foreground/60 flex items-center gap-1">
      <Shield size={9} />
      stable #{rankPosition}
    </span>
  );
}

// ─── RELEASE TOP CARD ─────────────────────────────────────────────────────────

interface TopCardProps {
  snap: CanonicalSymbolSnapshot;
  rank: number;
  onClick: () => void;
  currentCanonicalGeneration: number;
  isLowSignal?: boolean;
}

function TopCard({
  snap,
  rank,
  onClick,
  currentCanonicalGeneration,
  isLowSignal,
}: TopCardProps) {
  const {
    identity,
    market,
    scoringTruth,
    dataTruth,
    presentationTruth,
    engineTruth,
    isRevalidating,
    frozenCanonical,
  } = snap;

  const pct = market.priceChangePercent24h;
  const isUp = pct >= 0;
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

  const isPostEntry =
    engineTruth.releaseState === "IGNITION" ||
    engineTruth.releaseState === "EXPANSION_ACTIVE" ||
    engineTruth.releaseState === "CONTINUATION_BUILD" ||
    engineTruth.releaseState === "SECONDARY_IGNITION" ||
    engineTruth.releaseState === "EXHAUST_RISK";

  const borderClass = getCardBorderClass(snap);

  const generationLag =
    currentCanonicalGeneration - (snap.generationIds?.canonicalGeneration ?? 0);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`bg-card border-2 ${borderClass} rounded p-3 flex flex-col gap-2 hover:bg-card/80 transition-all duration-150 text-left cursor-pointer${isLowSignal ? " opacity-90" : ""}`}
      data-ocid={`release-top-card-${identity.symbol}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[10px] data-mono text-muted-foreground shrink-0">
            #{rank}
          </span>
          <span className="font-mono text-sm font-bold text-foreground truncate">
            {identity.symbol}
          </span>
          <div className={`health-dot ${dotClass} shrink-0`} />
        </div>
        <div className="flex flex-col items-end gap-1">
          <CanonicalTruthIndicator
            isRevalidating={isRevalidating}
            frozenCanonical={frozenCanonical}
            isStale={dataTruth.isStale}
            generationLag={generationLag}
          />
          {isLowSignal && (
            <span
              className="text-[9px] data-mono px-1 py-0.5 rounded bg-amber-500/10 text-amber-400/80 border border-amber-500/30 shrink-0"
              title="Low Signal Mode — market conditions are low-signal"
            >
              LOW SIGNAL
            </span>
          )}
        </div>
      </div>

      {/* Context metadata: Lane / Tier / Maturity — explains the orthogonal dimensions */}
      <ContextMetadataRow snap={snap} />

      {/* UIAK Gauge */}
      <div className="flex justify-center">
        <UIAKGaugeMini score={scoringTruth.uiak.total} />
      </div>

      {/* Canonical state — main engine verdict */}
      <div className="flex items-center justify-between gap-2">
        <StateChip state={engineTruth.releaseState} frozen={frozenCanonical} />
        <StateSinceLabel
          lastStateTransition={engineTruth.lastStateTransition}
          initialStateCommitted={engineTruth.initialStateCommitted ?? false}
        />
      </div>

      {/* Price + change */}
      <div className="flex items-center justify-between text-xs data-mono">
        <span className="text-muted-foreground truncate">
          {market.price > 0
            ? `$${market.price.toLocaleString(undefined, { maximumFractionDigits: 5 })}`
            : "—"}
        </span>
        <span className={isUp ? "text-green-400" : "text-red-400"}>
          {pct !== 0 ? `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%` : "0.00%"}
        </span>
      </div>

      {/* Coefficients */}
      <div className="flex gap-1.5 flex-wrap">
        <CoeffChip
          label="E"
          value={scoringTruth.coefficients.entry}
          type="entry"
          status={scoringTruth.coefficients.entryStatus}
        />
        {isPostEntry && (
          <CoeffChip
            label="H"
            value={scoringTruth.coefficients.hold}
            type="hold"
            status={scoringTruth.coefficients.holdStatus}
          />
        )}
      </div>

      {/* Engine partial badge — visible when 3+ coefficients not computed */}
      <EnginePartialBadge snap={snap} />

      {/* Blocker — prominent when EntryCoeff >= 50 + IDLE, subdued otherwise */}
      <BlockerRow snap={snap} />

      {/* Hysteresis + timestamp */}
      <div className="flex items-center justify-between">
        <HysteresisLabel rankPosition={scoringTruth.rankPosition} />
        <div className="flex items-center gap-1 text-[10px] data-mono text-muted-foreground/50">
          <Clock size={9} />
          {lastUpdated}
        </div>
      </div>
    </button>
  );
}

// ─── SKELETON CARDS ──────────────────────────────────────────────────────────

function TopCardSkeleton() {
  return (
    <div className="bg-card border border-border rounded p-3 flex flex-col gap-2.5 animate-pulse">
      <div className="h-4 w-20 bg-muted rounded" />
      <div className="h-16 w-28 mx-auto bg-muted rounded" />
      <div className="h-5 w-24 mx-auto bg-muted rounded" />
      <div className="h-4 w-full bg-muted/50 rounded" />
    </div>
  );
}

// ─── RELEASE TOP TAB ─────────────────────────────────────────────────────────

export function ReleaseTOPTab() {
  const navigate = useNavigate();
  const top5 = useEngineStore((s) => s.top5);
  const symbols = useEngineStore((s) => s.symbols);
  const isInitialized = useEngineStore((s) => s.isInitialized);
  const pollingStatus = useEngineStore((s) => s.pollingStatus);
  const rankingTruth = useEngineStore((s) => s.diagnostics.rankingTruth);
  const canonicalGeneration = useEngineStore((s) => s.canonicalGeneration);
  const eligibility = useEngineStore((s) => s.diagnostics.eligibility);

  const adaptiveMode = eligibility.adaptiveMode;
  const effectiveThreshold = eligibility.adaptiveThreshold;

  const snaps = top5
    .map((sym) => symbols.get(sym))
    .filter((s): s is CanonicalSymbolSnapshot => s !== undefined);

  const lastRecompute = rankingTruth.lastStabilizationAt
    ? `${new Date(rankingTruth.lastStabilizationAt).toISOString().slice(11, 19)} UTC`
    : null;

  return (
    <div className="p-4" data-ocid="release-top-tab">
      {/* Section header */}
      <div className="flex items-start justify-between mb-5 gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2
              className={`text-xs uppercase tracking-widest font-mono font-semibold ${
                adaptiveMode ? "text-amber-400/80" : "text-muted-foreground"
              }`}
            >
              {adaptiveMode
                ? "Top 5 — Low Signal Mode"
                : "Top 5 Release Candidates"}
            </h2>
            {adaptiveMode && (
              <span
                className="text-[9px] data-mono px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300"
                title={`No symbols passing strict UIAK 45 threshold. Showing best available with threshold lowered to ${effectiveThreshold}.`}
              >
                UIAK ≥{effectiveThreshold}
              </span>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground/60 font-mono mt-1">
            {adaptiveMode
              ? `Market conditions are low-signal — showing best available candidates (threshold: ${effectiveThreshold})`
              : `Non-macro release candidates ranked by UIAK · stabilized across ${rankingTruth.stabilizationWindowMs / 1000}s window`}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          {lastRecompute && (
            <div className="flex items-center gap-2 text-[10px] data-mono text-muted-foreground border border-border rounded px-2 py-1">
              <span>{lastRecompute}</span>
              <span
                className={`px-1 py-0.5 rounded text-[9px] ${rankingTruth.addedThisCycle.length > 0 || rankingTruth.droppedThisCycle.length > 0 ? "bg-amber-500/20 text-amber-300" : "bg-green-500/10 text-green-400"}`}
              >
                {rankingTruth.addedThisCycle.length > 0 ||
                rankingTruth.droppedThisCycle.length > 0
                  ? "RECOMPUTED"
                  : "STABLE"}
              </span>
            </div>
          )}
          <div className="text-[9px] data-mono text-muted-foreground/50 border border-border/40 rounded px-1.5 py-0.5">
            gen {canonicalGeneration}
          </div>
        </div>
      </div>

      {/* Not initialized — show skeletons with progress */}
      {!isInitialized && (
        <div>
          <div className="mb-4 flex items-center gap-2 text-xs data-mono text-muted-foreground">
            <div className="w-2 h-2 rounded-full bg-primary animate-pulse" />
            <span>Discovering Release Universe… ({pollingStatus.stage})</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
            {["s1", "s2", "s3", "s4", "s5"].map((k) => (
              <TopCardSkeleton key={k} />
            ))}
          </div>
        </div>
      )}

      {/* Initialized but no candidates yet */}
      {isInitialized && snaps.length === 0 && (
        <div className="flex flex-col items-center justify-center py-12 gap-3">
          {/* Pipeline broken — show explicit failure reason */}
          {eligibility.promoted > 0 &&
            eligibility.deepAnalysisRunningCount === 0 && (
              <div
                className="flex items-start gap-2 text-xs data-mono px-4 py-3 rounded border border-red-500/60 bg-red-500/10 text-red-300 max-w-lg w-full"
                data-ocid="release-top-pipeline-alert"
              >
                <span className="font-bold shrink-0 text-sm">⚠</span>
                <span>
                  <strong>PIPELINE ALERT:</strong> {eligibility.promoted}{" "}
                  promoted symbols exist but processSymbol has not run (deep
                  analysis = 0). Top 5 is empty because the release pipeline is
                  broken — not because the market has no candidates. Check
                  Diagnostics → C for details.
                </span>
              </div>
            )}
          {/* Pipeline ran but all were rejected */}
          {eligibility.promoted > 0 &&
            eligibility.deepAnalysisRunningCount > 0 &&
            eligibility.q5Count === 0 && (
              <div
                className="flex items-start gap-2 text-xs data-mono px-4 py-3 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 max-w-lg w-full"
                data-ocid="release-top-canonical-rejected"
              >
                <span className="font-bold shrink-0">⚡</span>
                <span>
                  <strong>{eligibility.deepAnalysisRunningCount}</strong>{" "}
                  symbols processed, <strong>0</strong> reached Q5. All promoted
                  symbols were rejected after deep analysis. Check Diagnostics →
                  C for rejection reasons.
                </span>
              </div>
            )}
          {/* Normal: pipeline working, just no qualifying UIAK */}
          {(eligibility.promoted === 0 || eligibility.q5Count > 0) && (
            <>
              <div className="text-xs data-mono text-muted-foreground">
                No qualifying candidates yet — cycle {rankingTruth.cycleCount}
              </div>
              <div className="text-[11px] text-muted-foreground/50 font-mono max-w-xs text-center">
                Stabilization requires {2} cycles. Minimum UIAK threshold (
                {effectiveThreshold}) not yet met for release universe.
              </div>
              {rankingTruth.cycleCount >= 4 && !adaptiveMode && (
                <div className="text-[10px] data-mono text-muted-foreground/40 max-w-xs text-center mt-1">
                  Adaptive mode activates after {8} cycles with no candidates.
                  Currently at cycle {rankingTruth.cycleCount}.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Cards */}
      {isInitialized && snaps.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
            {snaps.map((snap, idx) => (
              <TopCard
                key={snap.identity.symbol}
                snap={snap}
                rank={idx + 1}
                currentCanonicalGeneration={canonicalGeneration}
                isLowSignal={adaptiveMode}
                onClick={() =>
                  navigate({
                    to: "/symbol/$symbol",
                    params: { symbol: snap.identity.symbol },
                  })
                }
              />
            ))}
          </div>

          {snaps.length < 5 && (
            <div className="mt-4 text-[11px] data-mono text-muted-foreground/50 text-center border border-border/30 rounded py-2">
              Waiting for more quality setups — {5 - snaps.length} slot
              {5 - snaps.length > 1 ? "s" : ""} available
            </div>
          )}

          {/* Shift summary */}
          {(rankingTruth.addedThisCycle.length > 0 ||
            rankingTruth.droppedThisCycle.length > 0) && (
            <div className="mt-3 flex gap-4 text-[11px] data-mono">
              {rankingTruth.addedThisCycle.length > 0 && (
                <span className="text-green-400">
                  ↑ {rankingTruth.addedThisCycle.join(", ")}
                </span>
              )}
              {rankingTruth.droppedThisCycle.length > 0 && (
                <span className="text-red-400">
                  ↓ {rankingTruth.droppedThisCycle.join(", ")}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
