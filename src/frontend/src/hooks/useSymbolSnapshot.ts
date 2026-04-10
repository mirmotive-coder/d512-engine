// ─── SYMBOL SNAPSHOT HOOK (Channel B) ────────────────────────────────────────
// Subscribes to the store with a granular selector.
// Returns a memoized scoring snapshot — only changes when actual values change.
// Does NOT tick on every 1s heartbeat — only updates on real canonical changes.

import { useMemo } from "react";
import { useEngineStore } from "../store/engine";
import type {
  CoefficientComputedStatus,
  DataHealthClass,
  ExitBreakdown,
  HoldBreakdown,
  MacroCoefficients,
  ReleaseState,
  StateTransitionRecord,
  SymbolLane,
  TFMode,
  TierClass,
  UIAKScores,
  WhyNowBreakdown,
} from "../types/d512";

// ─── SCORING SNAPSHOT TYPE ────────────────────────────────────────────────────
// Only the fields needed for supervision rendering.
// Derived from CanonicalSymbolSnapshot — does not expose raw store shape.

export interface ScoringSnapshot {
  // Identity
  symbol: string;
  lane: SymbolLane;
  tier: TierClass;
  maturity: TFMode;

  // Engine truth
  engineState: ReleaseState;
  blockerReason: string | null;
  ineligibilityReason: string | null;
  lastStateTransition: number | null;
  initialStateCommitted: boolean;

  // Coefficients
  entryCoefficient: number;
  entryStatus: CoefficientComputedStatus;
  holdCoefficient: number;
  holdStatus: CoefficientComputedStatus;
  exitCoefficient: number;
  exitStatus: CoefficientComputedStatus;
  blowOffRisk: number;
  blowOffRiskStatus: CoefficientComputedStatus;

  // Breakdowns
  entryBreakdown: WhyNowBreakdown | null;
  holdBreakdown: HoldBreakdown | null;
  exitBreakdown: ExitBreakdown | null;

  // UIAK
  uiakScore: UIAKScores;

  // Scoring flags
  rankPosition: number | null;
  promotionScore: number;
  invalidationTriggers: string[];
  continuationShelf: boolean;
  exhaustionCluster: boolean;
  lastScoredAt: number | null;

  // Data health
  klines15mHealth: DataHealthClass;
  klines5mHealth: DataHealthClass;
  klines1mHealth: DataHealthClass;
  tickerHealth: DataHealthClass;
  isStale: boolean;

  // Timing
  computedAt: number;

  // Market
  price: number;
  priceChangePercent24h: number;
  volume24hUSDT: number;
  quoteVolume24h: number;

  // Presentation
  reliabilityWarning: string | null;

  // Macro
  macroCoefficients?: MacroCoefficients;

  // Integrity
  isRevalidating: boolean;
  frozenCanonical: boolean;

  // State transition history (release universe only)
  stateTransitionHistory: StateTransitionRecord[];
}

// ─── HOOK ─────────────────────────────────────────────────────────────────────

export function useSymbolSnapshot(symbolKey: string): ScoringSnapshot | null {
  // Subscribe with a granular selector — re-renders ONLY when this symbol's snapshot changes
  const snap = useEngineStore((state) => state.symbols.get(symbolKey));

  // Memoize the derived scoring snapshot — avoids object churn on unrelated store updates
  return useMemo((): ScoringSnapshot | null => {
    if (!snap) return null;

    const {
      identity,
      engineTruth,
      scoringTruth,
      dataTruth,
      market,
      presentationTruth,
      macroCoefficients,
    } = snap;
    const coeff = scoringTruth.coefficients;

    return {
      symbol: identity.symbol,
      lane: identity.lane,
      tier: engineTruth.tier,
      maturity: identity.tfMode,

      engineState: engineTruth.releaseState,
      blockerReason: engineTruth.blockerReason ?? null,
      ineligibilityReason: engineTruth.ineligibilityReason,
      lastStateTransition: engineTruth.lastStateTransition,
      initialStateCommitted: engineTruth.initialStateCommitted,

      entryCoefficient: coeff.entry,
      entryStatus: coeff.entryStatus,
      holdCoefficient: coeff.hold,
      holdStatus: coeff.holdStatus,
      exitCoefficient: coeff.exit,
      exitStatus: coeff.exitStatus,
      blowOffRisk: coeff.blowOffRisk,
      blowOffRiskStatus: coeff.blowOffRiskStatus,

      entryBreakdown: engineTruth.whyNowBreakdown ?? null,
      holdBreakdown: engineTruth.holdBreakdown ?? null,
      exitBreakdown: engineTruth.exitBreakdown ?? null,

      uiakScore: scoringTruth.uiak,

      rankPosition: scoringTruth.rankPosition,
      promotionScore: scoringTruth.promotionScore,
      invalidationTriggers: scoringTruth.invalidationTriggers,
      continuationShelf: scoringTruth.continuationShelf,
      exhaustionCluster: scoringTruth.exhaustionCluster,
      lastScoredAt: scoringTruth.lastScoredAt,

      klines15mHealth: dataTruth.klines15mHealth,
      klines5mHealth: dataTruth.klines5mHealth,
      klines1mHealth: dataTruth.klines1mHealth,
      tickerHealth: dataTruth.tickerHealth,
      isStale: dataTruth.isStale,

      computedAt: snap.computedAt,

      price: market.price,
      priceChangePercent24h: market.priceChangePercent24h,
      volume24hUSDT: market.volume24hUSDT,
      quoteVolume24h: market.quoteVolume24h,

      reliabilityWarning: presentationTruth.reliabilityWarning,

      macroCoefficients,

      isRevalidating: snap.isRevalidating,
      frozenCanonical: snap.frozenCanonical,

      stateTransitionHistory: engineTruth.stateTransitionHistory ?? [],
    };
  }, [snap]);
}

export default useSymbolSnapshot;
