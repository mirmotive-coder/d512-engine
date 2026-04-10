// ─── PRESSURE CANDIDATES TAB ─────────────────────────────────────────────────
// Top 10 non-Top-5 symbols developing toward release — compact list view
// ZERO-TRUTH FILTER: Only symbols with UIAK>0, Entry>0, state not IDLE, Q>=Q3 may render.

import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { useMemo, useState } from "react";
import { useEngineStore } from "../../store/engine";
import type { CanonicalSymbolSnapshot, ReleaseState } from "../../types/d512";
import { SNAPSHOT_QUALITY_RANK, SnapshotQualityLevel } from "../../types/d512";

// ─── TYPES ───────────────────────────────────────────────────────────────────

type FilterMode = "all" | "developing" | "loading" | "watching";

const FILTER_LABELS: Record<FilterMode, string> = {
  all: "All",
  developing: "Developing",
  loading: "Loading",
  watching: "Watching",
};

const DEVELOPING_STATES: ReleaseState[] = [
  "ACCUMULATING",
  "COMPRESSING",
  "BUILDING",
];
const LOADING_STATES: ReleaseState[] = ["LOADED", "ARMED", "ENTRY_NOW"];
// NOTE: "watching" filter is intentionally kept but only shows non-IDLE states
// that are in early development — no IDLE symbols appear regardless of filter.
const WATCHING_STATES: ReleaseState[] = ["BUILDING"];

// ─── ZERO-TRUTH FILTER ────────────────────────────────────────────────────────
// CRITICAL: Symbols must pass ALL conditions to appear in Pressure lane.
// No symbol with UIAK=0, Entry=0, IDLE state, or low snapshot quality may render.

function passesZeroTruthFilter(
  snap: CanonicalSymbolSnapshot,
  top5Set: Set<string>,
): boolean {
  // Must be RELEASE_UNIVERSE — never MACRO_CORE or EXCLUDED
  if (snap.identity.lane !== "RELEASE_UNIVERSE") return false;

  // Must not be in Top 5
  if (top5Set.has(snap.identity.symbol)) return false;

  // Must pass tradability
  if (snap.engineTruth.tradabilityClass !== "TRADABLE") return false;

  // UIAK must be non-zero — zero-truth row must not render
  if (snap.scoringTruth.uiak.total <= 0) return false;

  // Entry coefficient must be non-zero OR state must be past IDLE
  const hasEntrySignal = snap.scoringTruth.coefficients.entry > 0;
  const isPastIdle = snap.engineTruth.releaseState !== "IDLE";
  if (!hasEntrySignal && !isPastIdle) return false;

  // State must not be IDLE — IDLE symbols have no pressure truth
  if (snap.engineTruth.releaseState === "IDLE") return false;

  // Snapshot quality must be Q3 or better — Q0/Q1/Q2 have insufficient canonical truth
  const qualityRank = SNAPSHOT_QUALITY_RANK[snap.snapshotQuality];
  const minQualityRank = SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q3];
  if (qualityRank < minQualityRank) return false;

  return true;
}

// ─── TIER PILL ────────────────────────────────────────────────────────────────

function TierPill({ tier }: { tier: string }) {
  const cls =
    tier === "CRITICAL"
      ? "bg-red-500/20 text-red-300 border-red-500/40"
      : tier === "HOT"
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : tier === "WARM"
          ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
          : "bg-muted/30 text-muted-foreground border-border/40";

  return (
    <span
      className={`text-[9px] data-mono uppercase tracking-wider border rounded px-1.5 py-0.5 ${cls}`}
    >
      {tier}
    </span>
  );
}

// ─── STATE CHIP ──────────────────────────────────────────────────────────────

function StateChip({ state }: { state: ReleaseState }) {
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

  const cls = isEntry
    ? "status-badge status-entry-now pulse-urgent text-[9px]"
    : isHot
      ? "text-[9px] data-mono px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-500/30"
      : isActive
        ? "text-[9px] data-mono px-1.5 py-0.5 rounded border bg-green-500/15 text-green-300 border-green-500/30"
        : isExit
          ? "text-[9px] data-mono px-1.5 py-0.5 rounded border bg-purple-500/15 text-purple-300 border-purple-500/30"
          : "text-[9px] data-mono px-1.5 py-0.5 rounded border bg-muted/20 text-muted-foreground border-border/30";

  return <span className={cls}>{state.replace(/_/g, " ")}</span>;
}

// ─── TREND ARROW ─────────────────────────────────────────────────────────────

function TrendArrow({ pct }: { pct: number }) {
  if (pct > 1) return <ArrowUp size={11} className="text-green-400 shrink-0" />;
  if (pct < -1)
    return <ArrowDown size={11} className="text-red-400 shrink-0" />;
  return <ArrowRight size={11} className="text-muted-foreground/40 shrink-0" />;
}

// ─── HEALTH DOT ──────────────────────────────────────────────────────────────

function HealthDot({
  color,
}: { color: CanonicalSymbolSnapshot["presentationTruth"]["healthDotColor"] }) {
  const cls =
    color === "green"
      ? "health-ready"
      : color === "yellow"
        ? "health-degraded"
        : color === "red"
          ? "health-failed"
          : "bg-muted-foreground/30";
  return <div className={`health-dot ${cls} shrink-0`} />;
}

// ─── CANDIDATE ROW ────────────────────────────────────────────────────────────

interface CandidateRowProps {
  snap: CanonicalSymbolSnapshot;
  onClick: () => void;
}

function CandidateRow({ snap, onClick }: CandidateRowProps) {
  const {
    identity,
    market,
    scoringTruth,
    dataTruth,
    presentationTruth,
    engineTruth,
  } = snap;
  const pct = market.priceChangePercent24h;
  const lastUpdated = dataTruth.lastFetchedAt
    ? `${new Date(dataTruth.lastFetchedAt).toISOString().slice(11, 19)}`
    : "—";

  const uiakPct = Math.min(100, scoringTruth.uiak.total);
  const barColor =
    uiakPct >= 70
      ? "bg-red-500/70"
      : uiakPct >= 50
        ? "bg-amber-500/70"
        : uiakPct >= 30
          ? "bg-primary/70"
          : "bg-muted-foreground/30";

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-2 px-3 py-2 hover:bg-muted/20 transition-colors duration-100 text-left border-b border-border/20 last:border-0 cursor-pointer"
      data-ocid={`pressure-row-${identity.symbol}`}
    >
      {/* Symbol */}
      <span className="font-mono text-xs font-semibold text-foreground w-24 truncate shrink-0">
        {identity.symbol}
      </span>

      {/* State */}
      <div className="w-28 shrink-0">
        <StateChip state={engineTruth.releaseState} />
      </div>

      {/* UIAK */}
      <div className="flex items-center gap-1.5 w-20 shrink-0">
        <span className="data-mono text-xs text-foreground w-6 text-right">
          {scoringTruth.uiak.total}
        </span>
        <div className="flex-1 h-1 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full ${barColor}`}
            style={{ width: `${uiakPct}%` }}
          />
        </div>
      </div>

      {/* Entry coeff */}
      <span className="data-mono text-xs text-muted-foreground w-8 shrink-0 text-right">
        E{scoringTruth.coefficients.entry}
      </span>

      {/* Tier */}
      <div className="w-14 shrink-0">
        <TierPill tier={engineTruth.tier} />
      </div>

      {/* Health + trend */}
      <div className="flex items-center gap-1 shrink-0">
        <HealthDot color={presentationTruth.healthDotColor} />
        <TrendArrow pct={pct} />
      </div>

      {/* Last update */}
      <span className="data-mono text-[10px] text-muted-foreground/50 ml-auto shrink-0">
        {lastUpdated}
      </span>
    </button>
  );
}

// ─── PRESSURE CANDIDATES TAB ─────────────────────────────────────────────────

export function PressureCandidatesTab() {
  const navigate = useNavigate();
  const symbols = useEngineStore((s) => s.symbols);
  const top5 = useEngineStore((s) => s.top5);
  const isInitialized = useEngineStore((s) => s.isInitialized);
  const eligibility = useEngineStore((s) => s.diagnostics.eligibility);
  const [filter, setFilter] = useState<FilterMode>("all");

  const top5Set = useMemo(() => new Set(top5), [top5]);

  // Get candidates: apply strict zero-truth filter first, then sort by UIAK + entry coeff
  const allCandidates = useMemo(() => {
    const result: CanonicalSymbolSnapshot[] = [];
    for (const snap of symbols.values()) {
      // MANDATORY: zero-truth filter — IDLE/UIAK=0/Q<Q3 symbols must never appear
      if (!passesZeroTruthFilter(snap, top5Set)) continue;
      result.push(snap);
    }
    result.sort((a, b) => {
      const scoreA =
        a.scoringTruth.uiak.total + a.scoringTruth.coefficients.entry * 0.3;
      const scoreB =
        b.scoringTruth.uiak.total + b.scoringTruth.coefficients.entry * 0.3;
      return scoreB - scoreA;
    });
    return result.slice(0, 10);
  }, [symbols, top5Set]);

  const filtered = useMemo(() => {
    if (filter === "all") return allCandidates;
    if (filter === "developing")
      return allCandidates.filter((s) =>
        (DEVELOPING_STATES as ReleaseState[]).includes(
          s.engineTruth.releaseState,
        ),
      );
    if (filter === "loading")
      return allCandidates.filter((s) =>
        (LOADING_STATES as ReleaseState[]).includes(s.engineTruth.releaseState),
      );
    if (filter === "watching")
      return allCandidates.filter((s) =>
        (WATCHING_STATES as ReleaseState[]).includes(
          s.engineTruth.releaseState,
        ),
      );
    return allCandidates;
  }, [allCandidates, filter]);

  return (
    <div className="p-4" data-ocid="pressure-candidates-tab">
      {/* Header */}
      <div className="mb-4">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground font-mono font-semibold">
          Pressure Building
        </h2>
        <p className="text-[11px] text-muted-foreground/60 font-mono mt-1">
          Developing candidates below Top 5 — promoted non-zero canonical
          snapshots only
        </p>
      </div>

      {/* Filters */}
      <div
        className="flex gap-2 mb-4 flex-wrap"
        role="toolbar"
        aria-label="Filter pressure candidates"
      >
        {(Object.keys(FILTER_LABELS) as FilterMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => setFilter(mode)}
            className={`text-[11px] data-mono uppercase px-2.5 py-1 rounded border transition-colors duration-100 ${
              filter === mode
                ? "border-primary text-foreground bg-primary/10"
                : "border-border/40 text-muted-foreground hover:border-border hover:text-foreground"
            }`}
            data-ocid={`pressure-filter-${mode}`}
          >
            {FILTER_LABELS[mode]}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="bg-card border border-border rounded overflow-hidden">
        {/* Column headers */}
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border bg-muted/10">
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider w-24 shrink-0">
            Symbol
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider w-28 shrink-0">
            State
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider w-20 shrink-0">
            UIAK
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider w-8 shrink-0 text-right">
            EC
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider w-14 shrink-0">
            Tier
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider flex-1">
            Status
          </span>
          <span className="data-mono text-[10px] text-muted-foreground/60 uppercase tracking-wider shrink-0">
            Updated
          </span>
        </div>

        {!isInitialized && (
          <div className="px-3 py-6 text-center text-xs data-mono text-muted-foreground">
            Universe discovery in progress…
          </div>
        )}

        {isInitialized && filtered.length === 0 && (
          <div className="px-3 py-6 text-center space-y-1">
            <div className="text-xs data-mono text-muted-foreground">
              No qualifying pressure candidates
            </div>
            <div className="text-[11px] data-mono text-muted-foreground/50">
              Only promoted non-zero canonical snapshots (Q3+, UIAK&gt;0, not
              IDLE) are shown
            </div>
          </div>
        )}

        {filtered.map((snap) => (
          <CandidateRow
            key={snap.identity.symbol}
            snap={snap}
            onClick={() =>
              navigate({
                to: "/symbol/$symbol",
                params: { symbol: snap.identity.symbol },
              })
            }
          />
        ))}
      </div>

      {/* Universe footer */}
      {isInitialized && (
        <div className="mt-3 flex flex-wrap gap-4 text-[11px] data-mono text-muted-foreground/60 border-t border-border/20 pt-3">
          <span>{eligibility.totalDiscovered} symbols tracked</span>
          <span>{eligibility.tradable} tradable</span>
          <span>{eligibility.promoted} promoted</span>
          <span>
            {eligibility.excluded +
              eligibility.stablecoin +
              eligibility.wrapped +
              eligibility.thin}{" "}
            excluded
          </span>
        </div>
      )}
    </div>
  );
}
