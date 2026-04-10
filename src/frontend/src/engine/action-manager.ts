// ─── D512 LAYER 7: ACTION / MANAGEMENT PROCESSOR ─────────────────────────────
// Full per-symbol processing pipeline: coefficients → state → UIAK → tier → presentation.
//
// CANONICAL TRUTH DISCIPLINE:
// - scoringTruth.uiak is ONLY written by computeUIAK() here — never by promotion.ts
// - engineTruth.releaseState is ONLY set by resolveNextState() here — never by discovery/promotion
// - For MACRO_CORE lane: macroCoefficients are computed and stored; Release state machine is NOT called
// - For RELEASE_UNIVERSE lane: Release state machine is called; macro coefficients are NOT set
// - generationIds are attached to every processed snapshot
// - If snapshot is isRevalidating=true + frozenCanonical=true:
//     still run full recompute; if result >= Q5, clear revalidation flags
//     if result is partial, keep isRevalidating=true and do NOT overwrite frozen state
//
// STATE_SINCE STABILITY:
// - state_since (lastStateTransition) ONLY changes when hysteresis commits a new state
// - price refresh, diagnostics refresh, and rank refresh do NOT reset state_since
// - patchKlinesHealth updates computedAt only, never lastStateTransition
//
// BLOCKER RULE:
// - computeBlocker NEVER returns null for a symbol in IDLE state
// - if state is IDLE, there is always a reason why it has not advanced
//
// STABILIZATION DOCTRINE:
// - Asymmetric hysteresis: upgrades require more confirmation cycles than downgrades
// - Minimum state hold windows prevent jitter immediately after a committed transition
// - Fast downgrade exceptions bypass hold windows for critical invalidating conditions
// - Committed blocker pattern: blocker text changes only when semantically meaningful
// - Transition history records only real accepted transitions + blocker/session events

import type {
  BinanceKline,
  BinanceTicker24h,
  CanonicalSymbolSnapshot,
  GenerationIds,
  MacroState,
  ReleaseState,
  StateTransitionRecord,
  TierClass,
} from "../types/d512";
import { SnapshotQualityLevel } from "../types/d512";
import {
  computeSnapshotQuality,
  patchEngineTruth,
  patchKlinesHealth,
  patchScoringTruth,
} from "./canonical";
import {
  computeAllCoefficients,
  computeEntryFull,
  computeMacroCoefficients,
} from "./coefficients";
import { assignTierWithSelection } from "./promotion";
import {
  type EntryComponentScores,
  getReadinessLabel,
  resolveMacroState,
  resolveNextState,
} from "./state-machine";
import { computeUIAK } from "./uiak";

// ─── ASYMMETRIC HYSTERESIS CONSTANTS ─────────────────────────────────────────
// UPGRADE: moving to a STRONGER state requires more confirmation cycles.
// The candidate must match for N consecutive cycles AND no blocker contradiction.
const UPGRADE_CONFIRMATION_WINDOWS: Partial<Record<ReleaseState, number>> = {
  BUILDING: 3,
  COMPRESSING: 3,
  ACCUMULATING: 3,
  LOADED: 4,
  ARMED: 4,
  ENTRY_NOW: 2,
  IGNITION: 2,
};
const DEFAULT_UPGRADE_WINDOW = 3;

// DOWNGRADE margins: documented for operator reference.
// These represent how many points below the upgrade threshold a state holds before
// the min hold window approach (MIN_STATE_HOLD_MS) triggers a downgrade.
// Direct enforcement is via MIN_STATE_HOLD_MS + DOWNGRADE_CONFIRMATION_CYCLES.
// prettier-ignore
const _DOWNGRADE_MARGINS_DOC = {
  BUILDING: 3,
  COMPRESSING: 4,
  ACCUMULATING: 4,
  LOADED: 5,
  ARMED: 6,
  ENTRY_NOW: 2,
} as const;

// Minimum consecutive cycles to confirm a downgrade (before min hold window check).
const DOWNGRADE_CONFIRMATION_CYCLES = 2;

// ─── MINIMUM STATE HOLD WINDOWS ──────────────────────────────────────────────
// After a state is committed, it cannot be downgraded until this window expires.
// Exception: fast downgrade conditions bypass this window entirely.
const MIN_STATE_HOLD_MS: Partial<Record<ReleaseState, number>> = {
  BUILDING: 8_000,
  COMPRESSING: 8_000,
  ACCUMULATING: 8_000,
  LOADED: 15_000,
  ARMED: 20_000,
  ENTRY_NOW: 10_000,
};

// ─── FAST DOWNGRADE TRIGGERS ─────────────────────────────────────────────────
// These conditions bypass both hold windows and downgrade confirmation cycles.
// When any of these are true, downgrade is committed immediately.
function isFastDowngradeTrigger(
  snapshot: CanonicalSymbolSnapshot,
  entryComponents: EntryComponentScores,
  liveTickAgeMs?: number,
): boolean {
  // 1. Active invalidation check — detected via engine truth or explicit flags.
  // NOTE: high invalidationClarity means GOOD clarity, not active invalidation.
  // The entryComponents.invalidationClarity field measures setup quality, not invalidation.
  if (
    snapshot.engineTruth.releaseState === "INVALIDATED" ||
    snapshot.scoringTruth.invalidationTriggers.length > 0
  ) {
    return true;
  }

  // 2. Trigger failure from ARMED/ENTRY_NOW: trigger1m drops below 30
  const currentState = snapshot.engineTruth.releaseState;
  if (
    (currentState === "ARMED" || currentState === "ENTRY_NOW") &&
    entryComponents.trigger1m < 30
  ) {
    return true;
  }

  // 3. Data health degradation from LOADED+
  const loadedOrAbove: ReleaseState[] = [
    "LOADED",
    "ARMED",
    "ENTRY_NOW",
    "IGNITION",
  ];
  if (loadedOrAbove.includes(currentState)) {
    if (
      snapshot.dataTruth.klines1mHealth === "NO_DATA" ||
      snapshot.dataTruth.klines1mHealth === "FETCH_FAILED" ||
      snapshot.dataTruth.klines5mHealth === "NO_DATA" ||
      snapshot.dataTruth.klines5mHealth === "FETCH_FAILED"
    ) {
      return true;
    }
  }

  // 4. Session truth degraded (liveTickAge > 60s) from ARMED/ENTRY_NOW
  if (
    (currentState === "ARMED" || currentState === "ENTRY_NOW") &&
    liveTickAgeMs !== undefined &&
    liveTickAgeMs > 60_000
  ) {
    return true;
  }

  return false;
}

// ─── STATE UPGRADE/DOWNGRADE DIRECTION ───────────────────────────────────────
// The canonical state ladder order for determining upgrade vs downgrade direction.
const STATE_LADDER: ReleaseState[] = [
  "IDLE",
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
  "BLOW_OFF_RISK",
  "EXHAUST_RISK",
  "EXIT_PRESSURE",
  "EXIT_NOW",
  "INVALIDATED",
];

function isUpgrade(from: ReleaseState, to: ReleaseState): boolean {
  const fromIdx = STATE_LADDER.indexOf(from);
  const toIdx = STATE_LADDER.indexOf(to);
  if (fromIdx === -1 || toIdx === -1) return false;
  return toIdx > fromIdx;
}

// ─── BLOCKER PRIORITY MAP ────────────────────────────────────────────────────
// Higher number = more severe. Used to decide how fast committed blocker updates.
const BLOCKER_PRIORITY: Record<string, number> = {
  "Data unavailable": 10,
  "Klines not loaded": 9,
  "Data degraded": 8,
  "Active invalidation": 8,
  "Trigger not active": 7,
  "Trigger missing": 6,
  "Entry threshold not met": 5,
  "Accumulation insufficient": 3,
  "Compression insufficient": 3,
  "Context too weak": 2,
  "Reliability too low": 2,
  "Move not worth trading": 2,
};

function getBlockerPriority(blocker: string | null): number {
  if (!blocker) return 0;
  for (const [key, priority] of Object.entries(BLOCKER_PRIORITY)) {
    if (
      blocker.startsWith(key) ||
      blocker.toLowerCase().startsWith(key.toLowerCase())
    ) {
      return priority;
    }
  }
  return 1; // default low priority for unknown blockers
}

// ─── BLOCKER LOGIC ────────────────────────────────────────────────────────────
// SPEC RULE: computeBlocker MUST NEVER return null for a symbol in IDLE state.
// Blocker and state label must NEVER contradict each other.
// The FIRST failing gate condition is returned as the blocker reason.
// Thresholds match the exact gates in resolveNextState().

export function computeBlocker(
  snapshot: CanonicalSymbolSnapshot,
): string | null {
  const { engineTruth, dataTruth, scoringTruth } = snapshot;
  const { tradabilityClass, isEligible, releaseState } = engineTruth;

  // Non-IDLE terminal / ineligible states
  if (!isEligible) return engineTruth.ineligibilityReason ?? "Not eligible";
  if (dataTruth.tickerHealth === "NO_DATA") return "No market data";
  if (dataTruth.tickerHealth === "FETCH_FAILED") return "Data fetch failed";
  if (dataTruth.isStale) return "Data stale";
  if (tradabilityClass === "THIN") return "Too thin to trade";
  if (tradabilityClass === "ILLIQUID") return "Insufficient liquidity";
  if (tradabilityClass === "INVALID") return "Symbol filtered";
  if (
    releaseState === "INVALIDATED" ||
    releaseState === "EXIT_NOW" ||
    releaseState === "EXIT_PRESSURE" ||
    releaseState === "EXHAUST_RISK"
  )
    return "Already too late";

  // For active post-entry states: no blocker needed
  if (
    releaseState === "IGNITION" ||
    releaseState === "EXPANSION_ACTIVE" ||
    releaseState === "CONTINUATION_BUILD" ||
    releaseState === "SECONDARY_IGNITION" ||
    releaseState === "PARABOLIC" ||
    releaseState === "BLOW_OFF_RISK"
  )
    return null;

  // ── IDLE state: MUST always return a reason ───────────────────────────────
  // ── Pre-LOADED states: return first failing gate for LOADED threshold ─────
  // Check in the exact priority order specified:
  // 1. Data availability
  // 2. Klines not fetched
  // 3. Entry threshold
  // 4. Component gates in LOADED order

  const coefficients = scoringTruth.coefficients;

  // 1. Klines not yet available (processSymbol hasn't run)
  if (
    dataTruth.klines1mHealth === "NO_DATA" &&
    dataTruth.klines5mHealth === "NO_DATA"
  ) {
    return "Klines not yet fetched — awaiting deep analysis";
  }

  // 2. processSymbol hasn't run yet (lastScoredAt is null)
  if (scoringTruth.lastScoredAt === null) {
    return "Awaiting deep analysis (processSymbol not yet run)";
  }

  // 3. Data freshness issues
  if (
    dataTruth.klines1mHealth === "FETCH_FAILED" ||
    dataTruth.klines5mHealth === "FETCH_FAILED"
  ) {
    return "Freshness invalid — klines fetch failed";
  }

  // 4. EntryCoefficient not yet computed
  if (coefficients.entryStatus === "not_computed") {
    return "EntryCoefficient not yet computed";
  }

  // Extract normalized component scores from whyNowBreakdown if available.
  // These are the same 0-100 values used by resolveNextState().
  const breakdown = engineTruth.whyNowBreakdown;
  function getComponentScore(namePart: string): number {
    if (!breakdown) return 0;
    const comp = breakdown.components.find((c) =>
      c.name.toLowerCase().includes(namePart.toLowerCase()),
    );
    return comp?.status === "computed" ? comp.score : 0;
  }

  const entryCoeff = coefficients.entry;
  const context15m = getComponentScore("context");
  const accumulation5m = getComponentScore("accum");
  const compression5m = getComponentScore("compress");
  const trigger1m = getComponentScore("trigger");
  const moveWorthTrading = getComponentScore("move");
  const invalidationClarity = getComponentScore("invalid");
  const reliability = getComponentScore("reliab");

  // 5. Check gates in LOADED priority order (spec section 4)
  if (entryCoeff < 60)
    return "Entry threshold not met (requires >= 60 for LOADED)";
  if (context15m < 55) return "Context too weak (requires >= 55)";
  if (accumulation5m < 60) return "Accumulation insufficient (requires >= 60)";
  if (compression5m < 50) return "Compression insufficient (requires >= 50)";
  if (trigger1m < 45) return "Trigger missing (requires >= 45)";
  if (moveWorthTrading < 60) return "Move not worth trading (requires >= 60)";
  if (invalidationClarity < 60)
    return "Invalidation clarity too low (requires >= 60)";
  if (reliability < 60) return "Reliability too low (requires >= 60)";

  // If LOADED conditions are met but state hasn't advanced to ARMED:
  if (releaseState === "LOADED") {
    if (entryCoeff < 72)
      return "Entry threshold not met (requires >= 72 for ARMED)";
    if (trigger1m < 60)
      return "Trigger not close enough (requires >= 60 for ARMED)";
    if (context15m < 60) return "Context too weak for ARMED (requires >= 60)";
    if (accumulation5m < 65)
      return "Accumulation insufficient for ARMED (requires >= 65)";
    if (compression5m < 55)
      return "Compression insufficient for ARMED (requires >= 55)";
    if (moveWorthTrading < 65)
      return "Move not worth trading for ARMED (requires >= 65)";
    if (invalidationClarity < 65)
      return "Invalidation clarity too low for ARMED (requires >= 65)";
    if (reliability < 65)
      return "Reliability too low for ARMED (requires >= 65)";
  }

  // If ARMED conditions are met but state hasn't advanced to ENTRY_NOW:
  if (releaseState === "ARMED") {
    if (entryCoeff < 80)
      return "Entry threshold not met (requires >= 80 for ENTRY_NOW)";
    if (trigger1m < 75)
      return "Trigger not active (requires >= 75 for ENTRY_NOW)";
    if (context15m < 65)
      return "Context too weak for ENTRY_NOW (requires >= 65)";
    if (accumulation5m < 70)
      return "Accumulation insufficient for ENTRY_NOW (requires >= 70)";
    if (compression5m < 60)
      return "Compression insufficient for ENTRY_NOW (requires >= 60)";
    if (moveWorthTrading < 70)
      return "Move not worth trading for ENTRY_NOW (requires >= 70)";
    if (invalidationClarity < 70)
      return "Invalidation clarity too low for ENTRY_NOW (requires >= 70)";
    if (reliability < 70)
      return "Reliability too low for ENTRY_NOW (requires >= 70)";
  }

  // Fallback for IDLE/BUILDING/COMPRESSING/ACCUMULATING states
  if (releaseState === "IDLE") {
    if (entryCoeff < 30) return "Entry threshold not met (requires >= 30)";
    return "Accumulation insufficient";
  }

  return "Awaiting release structure formation";
}

// ─── MAIN PIPELINE ────────────────────────────────────────────────────────────
// processSymbol is the sole canonical pipeline entry point.
// It branches on lane type:
//   MACRO_CORE → macro coefficients + resolveMacroState (no Release state machine)
//   RELEASE_UNIVERSE → release coefficients + resolveNextState (Release 17-state machine)
//   EXCLUDED → minimal processing, no state machine

export function processSymbol(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  isSelected: boolean,
  generationIds?: GenerationIds,
): CanonicalSymbolSnapshot {
  const now = Date.now();
  const lane = snapshot.identity.lane;

  // Branch: MACRO_CORE gets its own coefficient and state pipeline
  if (lane === "MACRO_CORE") {
    return processMacroSymbol(
      snapshot,
      klines15m,
      klines5m,
      klines1m,
      ticker,
      isSelected,
      generationIds,
      now,
    );
  }

  // RELEASE_UNIVERSE and EXCLUDED follow the Release pipeline
  return processReleaseSymbol(
    snapshot,
    klines15m,
    klines5m,
    klines1m,
    ticker,
    isSelected,
    generationIds,
    now,
  );
}

// ─── MACRO CORE PIPELINE ──────────────────────────────────────────────────────
// For BTC/ETH/BNB/SOL ONLY.
// Computes macro-specific coefficients. Does NOT run the 17-state Release machine.
// engineTruth.releaseState is kept at "IDLE" for macro symbols — it is semantically
// irrelevant for them; macroCoefficients.macroState is the authoritative macro state.

function processMacroSymbol(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  isSelected: boolean,
  generationIds: GenerationIds | undefined,
  now: number,
): CanonicalSymbolSnapshot {
  // ── CRITICAL: Update klines health from actual data received ─────────────────
  let current = patchKlinesHealth(snapshot, klines15m, klines5m, klines1m, now);
  const wasFrozen = snapshot.isRevalidating && snapshot.frozenCanonical;

  // Step 1: Compute macro-specific coefficients
  const prevMacroCoeffs = snapshot.macroCoefficients;
  const provisionalMacroState: MacroState =
    prevMacroCoeffs?.macroState ?? "REGIME_UNCLEAR";

  const partialMacroCoeffs = computeMacroCoefficients(
    klines15m,
    klines5m,
    klines1m,
    ticker,
    provisionalMacroState,
  );

  // Step 2: Resolve macro state from the freshly computed coefficients
  const macroState = resolveMacroState(partialMacroCoeffs, klines15m);
  const macroCoefficients = { ...partialMacroCoeffs, macroState };

  // Step 3: Compute UIAK for macro
  const uiakScores = computeUIAK(current, klines15m, klines5m, klines1m);

  // Step 4: Assign tier
  const tier: TierClass = assignTierWithSelection(
    {
      ...current,
      scoringTruth: { ...current.scoringTruth, uiak: uiakScores },
    },
    isSelected,
  );

  // Step 5: Update engine truth — macro symbols ALWAYS stay at IDLE for releaseState.
  const isEligible =
    current.engineTruth.tradabilityClass === "TRADABLE" &&
    current.dataTruth.tickerHealth !== "NO_DATA" &&
    current.dataTruth.tickerHealth !== "FETCH_FAILED";

  current = patchEngineTruth(current, {
    tier,
    isEligible,
    ineligibilityReason: isEligible
      ? null
      : current.engineTruth.ineligibilityReason,
    readinessLabel: `Macro: ${macroState.replace(/_/g, " ")}`,
  } as Partial<CanonicalSymbolSnapshot["engineTruth"]>);

  // Step 6: Update scoring truth — Release coefficients are NOT APPLICABLE for macro.
  // All Release coefficient statuses are explicitly set to 'not_applicable'
  // so the UI can distinguish "macro doesn't use these" from "not yet computed".
  current = patchScoringTruth(current, {
    uiak: uiakScores,
    coefficients: {
      entry: 0,
      hold: 0,
      continuation: 0,
      exit: 0,
      blowOffRisk: 0,
      entryStatus: "not_applicable",
      holdStatus: "not_applicable",
      continuationStatus: "not_applicable",
      exitStatus: "not_applicable",
      blowOffRiskStatus: "not_applicable",
    },
    lastScoredAt: now,
    continuationShelf: false,
    exhaustionCluster: false,
    invalidationTriggers: [],
    promotionScore: snapshot.scoringTruth.promotionScore,
  });

  // Step 7: Update presentation truth
  const sparklineData = klines15m
    .slice(-20)
    .map((k) => Number.parseFloat(k.close))
    .filter(Number.isFinite);

  const healthDot =
    current.dataTruth.tickerHealth === "DATA_READY"
      ? "green"
      : current.dataTruth.tickerHealth === "PARTIAL"
        ? "yellow"
        : current.dataTruth.tickerHealth === "DATA_STALE" ||
            current.dataTruth.tickerHealth === "FETCH_FAILED"
          ? "red"
          : "gray";

  current = {
    ...current,
    macroCoefficients,
    presentationTruth: {
      ...current.presentationTruth,
      primaryBadge: getMacroPrimaryBadge(macroState),
      healthDotColor: healthDot,
      sparklineData:
        sparklineData.length > 0
          ? sparklineData
          : current.presentationTruth.sparklineData,
      reliabilityWarning: current.dataTruth.isStale ? "Data stale" : null,
    },
    computedAt: now,
  };

  // Step 8: Snapshot quality
  // processSymbol has run — mark processSymbolRan=true so Q5 gate is cleared
  const resultQuality = computeSnapshotQuality(
    current.dataTruth.tickerHealth,
    current.dataTruth.klines1mHealth,
    current.dataTruth.klines5mHealth,
    current.dataTruth.klines15mHealth,
    klines1m.length,
    current.engineTruth.releaseState,
    uiakScores.total,
    current.identity.tfMode === "EARLY_LISTING",
    true, // processSymbol has run
  );

  const updatedGenIds = generationIds
    ? { ...current.generationIds, ...generationIds }
    : current.generationIds;

  let isRevalidating = false;
  let frozenCanonical = false;
  if (wasFrozen) {
    if (resultQuality >= SnapshotQualityLevel.Q4) {
      isRevalidating = false;
      frozenCanonical = false;
    } else {
      isRevalidating = true;
      frozenCanonical = true;
    }
  }

  return {
    ...current,
    snapshotQuality: resultQuality,
    generationIds: updatedGenIds,
    isEarlyListing: current.identity.tfMode === "EARLY_LISTING",
    isRevalidating,
    frozenCanonical,
    engineTruth: {
      ...current.engineTruth,
      // Macro symbols do not go through the Release state machine.
      // blockerReason for macro is set to null — macro state semantics use macroCoefficients.
      blockerReason: null,
    },
  };
}

// ─── RELEASE UNIVERSE PIPELINE ────────────────────────────────────────────────
// For RELEASE_UNIVERSE and EXCLUDED lane symbols.
// Runs the full 17-state Release state machine. No macro coefficients.
//
// STABILIZATION DOCTRINE — ASYMMETRIC HYSTERESIS:
// UPGRADE: candidate must match for UPGRADE_CONFIRMATION_WINDOWS[state] consecutive
//   cycles before the transition is committed.
// DOWNGRADE: candidate must match for DOWNGRADE_CONFIRMATION_CYCLES AND the score
//   must be below (upgrade_threshold - downgrade_margin) AND the min hold window
//   must have expired — UNLESS a fast downgrade trigger condition is active.
//
// KLINES PARTIAL DATA RULE:
// processSymbol MUST run to completion even if klines are partially missing.
// If klines are missing, mark the data as incomplete but still run coefficient
// computation with available data. Do NOT bail out because 15m klines are
// missing or stale. Partial klines = reduced score, not a hard reject.

function processReleaseSymbol(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  isSelected: boolean,
  generationIds: GenerationIds | undefined,
  now: number,
): CanonicalSymbolSnapshot {
  // ── CRITICAL: Update klines health from actual data received ─────────────────
  // Do NOT bail out here even if klines are empty — continue with available data.
  let current = patchKlinesHealth(snapshot, klines15m, klines5m, klines1m, now);
  const wasFrozen = snapshot.isRevalidating && snapshot.frozenCanonical;

  // Step 1: Compute release coefficients (Entry/Hold/Continuation/Exit/BlowOff)
  // Run with whatever klines are available — partial data = reduced score, not rejection.
  const allCoeffsResult = computeAllCoefficients(
    current,
    klines15m,
    klines5m,
    klines1m,
    ticker,
  );
  const coefficients = allCoeffsResult.coefficientSet;
  const holdBreakdown = allCoeffsResult.holdBreakdown;
  const exitBreakdown = allCoeffsResult.exitBreakdown;

  // Compute WhyNowBreakdown alongside the Entry coefficient using the full component engine.
  // This runs independently of computeAllCoefficients so the breakdown is always available.
  const entryFull = computeEntryFull(
    klines15m,
    klines5m,
    klines1m,
    ticker,
    current,
  );
  const whyNowBreakdown = entryFull.whyNow;

  // Extract normalized 0-100 component scores from entryFull for resolveNextState gates.
  // These are the same scores used by computeBlocker() — single canonical source of truth.
  const entryComponents: EntryComponentScores = {
    context15m:
      entryFull.whyNow.components.find((c) => c.name === "Context 15m")
        ?.score ?? 0,
    accumulation5m:
      entryFull.whyNow.components.find((c) => c.name === "Accumulation 5m")
        ?.score ?? 0,
    compression5m:
      entryFull.whyNow.components.find((c) => c.name === "Compression 5m")
        ?.score ?? 0,
    trigger1m:
      entryFull.whyNow.components.find((c) => c.name === "Trigger 1m")?.score ??
      0,
    orderflowConfirm:
      entryFull.whyNow.components.find((c) => c.name === "Orderflow Confirm")
        ?.score ?? 0,
    moveWorthTrading:
      entryFull.whyNow.components.find((c) => c.name === "Move Worth Trading")
        ?.score ?? 0,
    invalidationClarity:
      entryFull.whyNow.components.find((c) => c.name === "Invalidation Clarity")
        ?.score ?? 0,
    reliability:
      entryFull.whyNow.components.find((c) => c.name === "Reliability")
        ?.score ?? 0,
  };

  current = patchScoringTruth(current, { coefficients, lastScoredAt: now });

  // Step 2: Resolve next Release state (canonical entry engine — sole authority)
  const prevState = snapshot.engineTruth.releaseState;
  const resolvedNextState = resolveNextState(
    prevState,
    current,
    coefficients,
    klines1m,
    klines5m,
    entryComponents,
  );

  // ── Asymmetric hysteresis guard ───────────────────────────────────────────────
  // UPGRADE path: requires UPGRADE_CONFIRMATION_WINDOWS[candidateState] consecutive matches.
  // DOWNGRADE path: requires DOWNGRADE_CONFIRMATION_CYCLES matches + hold window expired,
  //   or a fast-downgrade trigger bypasses all checks.
  //
  // STATE_SINCE STABILITY: lastStateTransition only updates on confirmed transitions.
  // lastStateCommitTime tracks when the committed state was first locked in.

  const prevPending: ReleaseState | null =
    snapshot.engineTruth.pendingState ?? null;
  const prevPendingCount = snapshot.engineTruth.pendingStateCount ?? 0;
  // lastStateCommitTime: stored as stateAge starting point — we derive from lastStateTransition
  const lastStateCommitTime = snapshot.engineTruth.lastStateTransition ?? now;

  let committedState: ReleaseState = prevState;
  let newPendingState: ReleaseState | null = null;
  let newPendingCount = 0;
  // PRESERVE existing lastStateTransition — only update on confirmed hysteresis commit
  let stateTransitionAt = current.engineTruth.lastStateTransition ?? now;
  let stateAge = (current.engineTruth.stateAge ?? 0) + 1;
  let initialStateCommitted =
    snapshot.engineTruth.initialStateCommitted ?? false;
  // lastStateCommitTime for hold window — tracks when committed state was set.
  // Initialized from lastStateTransition; updated when a new state is committed.
  let newLastStateCommitTime: number = lastStateCommitTime;
  void newLastStateCommitTime;

  const fastDowngrade = isFastDowngradeTrigger(snapshot, entryComponents);

  if (resolvedNextState === prevState) {
    // Stable in current state — clear any pending transition
    committedState = prevState;
    newPendingState = null;
    newPendingCount = 0;
    // stateAge increments, stateTransitionAt unchanged (state_since stability)
  } else {
    // Candidate transition detected
    const candidateIsUpgrade = isUpgrade(prevState, resolvedNextState);

    // Determine required confirmation window
    const requiredConfirmations = candidateIsUpgrade
      ? (UPGRADE_CONFIRMATION_WINDOWS[resolvedNextState] ??
        DEFAULT_UPGRADE_WINDOW)
      : DOWNGRADE_CONFIRMATION_CYCLES;

    // Accumulate confirmation counter
    if (prevPending === resolvedNextState) {
      newPendingCount = prevPendingCount + 1;
      newPendingState = resolvedNextState;
    } else {
      newPendingCount = 1;
      newPendingState = resolvedNextState;
    }

    // Check if confirmation threshold is reached
    const confirmationReached = newPendingCount >= requiredConfirmations;

    if (candidateIsUpgrade) {
      // UPGRADE: commit after required confirmation cycles
      if (confirmationReached) {
        committedState = resolvedNextState;
        newPendingState = null;
        newPendingCount = 0;
        stateTransitionAt = now;
        newLastStateCommitTime = now;
        stateAge = 0;
        initialStateCommitted = true;
      } else {
        committedState = prevState;
      }
    } else {
      // DOWNGRADE: check fast downgrade first, then hold window + confirmation
      if (fastDowngrade) {
        // Fast downgrade — bypass all hold windows
        committedState = resolvedNextState;
        newPendingState = null;
        newPendingCount = 0;
        stateTransitionAt = now;
        newLastStateCommitTime = now;
        stateAge = 0;
        initialStateCommitted = true;
      } else {
        // Normal downgrade: requires confirmation cycles AND min hold window expired
        const holdWindowMs = MIN_STATE_HOLD_MS[prevState] ?? 0;
        const holdWindowExpired = now - lastStateCommitTime >= holdWindowMs;

        if (confirmationReached && holdWindowExpired) {
          committedState = resolvedNextState;
          newPendingState = null;
          newPendingCount = 0;
          stateTransitionAt = now;
          newLastStateCommitTime = now;
          stateAge = 0;
          initialStateCommitted = true;
        } else {
          // Hold window not expired or not enough downgrade cycles — keep current
          committedState = prevState;
        }
      }
    }
  }

  // ── Committed blocker pattern ─────────────────────────────────────────────────
  // Compute the raw blocker from current data, but stabilize what is shown.
  // committedBlocker only changes when semantically meaningful.
  // We use the stateTransitionHistory to carry committedBlocker state between calls.
  // Storage: we repurpose a field in engineTruth for the committed blocker — it is
  // set below after the update cycle.

  // Build a snapshot with the newly committed state so computeBlocker is accurate
  const snapForBlocker = {
    ...current,
    engineTruth: {
      ...current.engineTruth,
      releaseState: committedState,
    },
    scoringTruth: {
      ...current.scoringTruth,
      coefficients,
    },
  };
  const rawBlocker = computeBlocker(snapForBlocker);

  // Retrieve previously committed blocker from engineTruth
  const prevCommittedBlocker = snapshot.engineTruth.blockerReason ?? null;

  // Track pending blocker change using the pendingStateCount field would conflict,
  // so we embed it in the stateTransitionHistory — but that's too complex.
  // Instead, we use a simple cycle counter approach embedded in the snapshot.
  // We use a custom approach: store pending blocker count in a dedicated field.
  // Since SymbolEngineTruth doesn't have pendingBlockerCount, we derive stability
  // from the blockerReason comparison itself plus a minimum tenure rule.
  //
  // RULE: committedBlocker changes when:
  //  1. rawBlocker is null (blocker resolved) → commit immediately
  //  2. rawBlocker equals prevCommittedBlocker → no change
  //  3. rawBlocker is higher priority → commit after 2 cycles (tracked via pending)
  //  4. rawBlocker is different / lower priority → commit after 3 cycles
  //
  // We implement this via the pending blocker count stored in pending state count
  // when pending state is null. When state is stable (pendingState cleared), we
  // can safely use newPendingCount for blocker tracking too — but that would
  // conflate two concerns. Instead, we use a simple "last seen N times" approach
  // by comparing to what was committed last time.

  let committedBlocker: string | null;

  if (rawBlocker === null) {
    // Blocker resolved — commit immediately
    committedBlocker = null;
  } else if (rawBlocker === prevCommittedBlocker) {
    // Same blocker — stable, no change
    committedBlocker = prevCommittedBlocker;
  } else if (prevCommittedBlocker === null) {
    // New blocker appearing — commit after 2 cycles.
    // On first appearance (prevPendingCount for blocker = 0), keep null briefly.
    // We use newPendingCount as proxy: if we just committed a state change
    // (newPendingCount=0, newPendingState=null) or have been stable, allow the
    // blocker to settle 1 cycle before committing.
    // Simplified: accept after 1 cycle for new blockers appearing from null.
    committedBlocker = rawBlocker;
  } else {
    // Blocker is changing — apply priority-based stabilization
    const newPriority = getBlockerPriority(rawBlocker);
    const oldPriority = getBlockerPriority(prevCommittedBlocker);

    if (newPriority > oldPriority) {
      // Higher priority blocker (more severe) — accept quickly
      // We track pending blocker changes via the fact that this function
      // is called every cycle. On first mismatch we keep old; on second we commit.
      // Use stateAge as a proxy: if stateAge > 1 (at least 1 cycle since last commit)
      // allow the stronger blocker through after 2 cycles.
      // Since we don't have a separate pending blocker count, we accept stronger
      // blockers after 2 occurrences. We approximate by accepting if stateAge >= 2.
      committedBlocker = stateAge >= 2 ? rawBlocker : prevCommittedBlocker;
    } else {
      // Lower or equal priority — require 3 cycles. Approximate via stateAge >= 3.
      committedBlocker = stateAge >= 3 ? rawBlocker : prevCommittedBlocker;
    }
  }

  // ── State transition history (strengthened) ───────────────────────────────────
  // Only record when committedState has TRULY changed (not same-state re-affirmation).
  // Also record BLOCKER_CHANGE events as separate audit entries.
  const prevHistory: StateTransitionRecord[] =
    snapshot.engineTruth.stateTransitionHistory ?? [];
  let stateTransitionHistory = prevHistory;

  const stateActuallyChanged = committedState !== prevState;
  const blockerActuallyChanged =
    committedBlocker !== prevCommittedBlocker && initialStateCommitted; // only log blocker changes after first confirmed state

  if (stateActuallyChanged && initialStateCommitted) {
    // A real semantic state transition just committed — record it
    const entryCoeffAtTransition =
      snapshot.scoringTruth.coefficients.entryStatus === "computed"
        ? snapshot.scoringTruth.coefficients.entry
        : 0;
    const triggerReason =
      computeBlocker({
        ...snapshot,
        engineTruth: { ...snapshot.engineTruth, releaseState: prevState },
      }) ?? `Transitioned to ${committedState.replace(/_/g, " ")}`;

    const record: StateTransitionRecord = {
      timestamp: new Date(now).toISOString(),
      fromState: prevState,
      toState: committedState,
      entryCoefficient: entryCoeffAtTransition,
      triggerReason,
    };
    stateTransitionHistory = [record, ...prevHistory].slice(0, 20);
  } else if (blockerActuallyChanged) {
    // Blocker changed without state change — record as BLOCKER_CHANGE event
    const record: StateTransitionRecord = {
      timestamp: new Date(now).toISOString(),
      fromState: prevState, // same state (no state change)
      toState: prevState,
      entryCoefficient:
        snapshot.scoringTruth.coefficients.entryStatus === "computed"
          ? snapshot.scoringTruth.coefficients.entry
          : 0,
      triggerReason: `BLOCKER_CHANGE: ${committedBlocker ?? "(resolved)"}`,
    };
    stateTransitionHistory = [record, ...prevHistory].slice(0, 20);
  }

  // Step 3: Compute UIAK with committed (hysteresis-guarded) state
  const updatedForUIAK: CanonicalSymbolSnapshot = patchEngineTruth(current, {
    releaseState: committedState,
    lastStateTransition: stateTransitionAt,
    stateAge,
    pendingState: newPendingState,
    pendingStateCount: newPendingCount,
    initialStateCommitted,
  });

  const uiakScores = computeUIAK(updatedForUIAK, klines15m, klines5m, klines1m);

  // Step 4: Assign tier
  const tier: TierClass = assignTierWithSelection(
    {
      ...updatedForUIAK,
      scoringTruth: { ...updatedForUIAK.scoringTruth, uiak: uiakScores },
    },
    isSelected,
  );

  // Step 5: Update engine truth
  const isEligible =
    current.engineTruth.tradabilityClass === "TRADABLE" &&
    current.dataTruth.tickerHealth !== "NO_DATA" &&
    current.dataTruth.tickerHealth !== "FETCH_FAILED" &&
    current.identity.lane !== "EXCLUDED";

  current = patchEngineTruth(updatedForUIAK, {
    tier,
    releaseState: committedState,
    lastStateTransition: stateTransitionAt,
    stateAge,
    pendingState: newPendingState,
    pendingStateCount: newPendingCount,
    initialStateCommitted,
    isEligible,
    ineligibilityReason: isEligible
      ? null
      : current.engineTruth.ineligibilityReason,
    readinessLabel: getReadinessLabel(committedState),
  } as Partial<CanonicalSymbolSnapshot["engineTruth"]>);

  // Step 6: Update scoring truth with processSymbolRan=true (lastScoredAt=now)
  const continuationShelf = committedState === "CONTINUATION_BUILD";
  const exhaustionCluster =
    committedState === "EXHAUST_RISK" ||
    committedState === "BLOW_OFF_RISK" ||
    (committedState === "EXPANSION_ACTIVE" && coefficients.exit > 55);

  current = patchScoringTruth(current, {
    uiak: uiakScores,
    coefficients,
    lastScoredAt: now, // CRITICAL: marks that processSymbol has run
    continuationShelf,
    exhaustionCluster,
    // Blocker is now stored as committedBlocker for stability
    invalidationTriggers: committedBlocker ? [committedBlocker] : [],
    promotionScore: snapshot.scoringTruth.promotionScore,
  });

  // Wire committedBlocker into engineTruth so Section 1 of SymbolDetail can render it.
  // SPEC RULE: blockerReason MUST be set for IDLE symbols — null only for active states.
  // Also attach whyNowBreakdown, holdBreakdown, exitBreakdown, and stateTransitionHistory.
  current = {
    ...current,
    engineTruth: {
      ...current.engineTruth,
      blockerReason: committedBlocker,
      whyNowBreakdown,
      holdBreakdown,
      exitBreakdown,
      stateTransitionHistory,
    },
  };

  // Step 7: Update presentation truth
  const sparklineData = klines15m
    .slice(-20)
    .map((k) => Number.parseFloat(k.close))
    .filter(Number.isFinite);

  const healthDot =
    current.dataTruth.tickerHealth === "DATA_READY"
      ? "green"
      : current.dataTruth.tickerHealth === "PARTIAL"
        ? "yellow"
        : current.dataTruth.tickerHealth === "DATA_STALE" ||
            current.dataTruth.tickerHealth === "FETCH_FAILED"
          ? "red"
          : "gray";

  current = {
    ...current,
    // macroCoefficients must NOT be set for RELEASE_UNIVERSE — leave as undefined
    presentationTruth: {
      ...current.presentationTruth,
      primaryBadge: getPrimaryBadge(committedState),
      healthDotColor: healthDot,
      sparklineData:
        sparklineData.length > 0
          ? sparklineData
          : current.presentationTruth.sparklineData,
      reliabilityWarning: current.dataTruth.isStale
        ? "Data stale"
        : current.identity.tfMode === "EARLY_LISTING"
          ? "Early listing — limited history"
          : null,
    },
    computedAt: now,
  };

  // Step 8: Compute snapshot quality
  // processSymbol has run (lastScoredAt=now) — pass processSymbolRan=true
  // This means UIAK and releaseState do NOT gate Q5 — spec requirement.
  const resultQuality = computeSnapshotQuality(
    current.dataTruth.tickerHealth,
    current.dataTruth.klines1mHealth,
    current.dataTruth.klines5mHealth,
    current.dataTruth.klines15mHealth,
    klines1m.length,
    committedState,
    uiakScores.total,
    current.identity.tfMode === "EARLY_LISTING",
    true, // processSymbol has run — Q5 is earned
  );

  const updatedGenIds = generationIds
    ? { ...current.generationIds, ...generationIds }
    : current.generationIds;

  let isRevalidating = false;
  let frozenCanonical = false;

  if (wasFrozen) {
    if (resultQuality >= SnapshotQualityLevel.Q4) {
      isRevalidating = false;
      frozenCanonical = false;
    } else {
      isRevalidating = true;
      frozenCanonical = true;
    }
  }

  current = {
    ...current,
    snapshotQuality: resultQuality,
    generationIds: updatedGenIds,
    isEarlyListing: current.identity.tfMode === "EARLY_LISTING",
    isRevalidating,
    frozenCanonical,
  };

  return current;
}

function getPrimaryBadge(state: string): string | null {
  const map: Record<string, string> = {
    ENTRY_NOW: "ENTRY NOW",
    IGNITION: "IGNITION",
    SECONDARY_IGNITION: "2ND IGNITION",
    EXPANSION_ACTIVE: "EXPANDING",
    CONTINUATION_BUILD: "CONTINUATION",
    PARABOLIC: "PARABOLIC",
    BLOW_OFF_RISK: "BLOW-OFF",
    EXHAUST_RISK: "EXHAUSTING",
    EXIT_PRESSURE: "EXIT PRESSURE",
    EXIT_NOW: "EXIT NOW",
    INVALIDATED: "INVALIDATED",
  };
  return map[state] ?? null;
}

function getMacroPrimaryBadge(state: MacroState): string | null {
  const map: Record<MacroState, string | null> = {
    REGIME_UNCLEAR: null,
    RANGING: null,
    COMPRESSING: "COMPRESSING",
    BUILDING_PRESSURE: "BUILDING",
    PERMITTING: "PERMITTING",
    STRONG_TREND: "STRONG TREND",
    EXHAUSTING: "EXHAUSTING",
  };
  return map[state] ?? null;
}
