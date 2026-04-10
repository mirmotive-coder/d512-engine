// ─── D512 ENGINE ORCHESTRATOR ─────────────────────────────────────────────────
// Runs the full engine cycle (Stage 2 cadence) and fast path (Stage 3 cadence).
// Calls every layer in strict order — no shortcuts, no synthetic fallback.
//
// CANONICAL TRUTH DISCIPLINE:
// - runFullCycle() seeds each symbol from current store snapshot before building
// - Monotonic overwrite guard in store prevents weaker snapshots from clobbering stronger ones
// - Fast path race fix: full cycle seeds from existing store state so upsertSymbol writes are preserved
// - canonicalGeneration is bumped only after a full successful high-quality batch

import { getCachedKlines, getCachedTicker24h } from "../lib/backend-client";
import {
  ADAPTIVE_CYCLES_THRESHOLD,
  ADAPTIVE_MIN_UIAK,
  KLINES_1M_INTERVAL,
  KLINES_5M_INTERVAL,
  KLINES_15M_INTERVAL,
  MACRO_SYMBOLS,
  TOP5_MIN_UIAK,
} from "../lib/constants";
import { useEngineStore } from "../store/engine";
import type {
  BinanceKline,
  CanonicalSymbolSnapshot,
  TierClass,
  Top5InvalidationRecord,
} from "../types/d512";
import { SNAPSHOT_QUALITY_RANK, SnapshotQualityLevel } from "../types/d512";
import { computeBlocker, processSymbol } from "./action-manager";
import { buildCanonicalSnapshot, computeSnapshotQuality } from "./canonical";
import {
  logError,
  updateEligibilityTruth,
  updateFreshnessTruth,
  updateHotPathTrace,
  updateRankingTruth,
  updateTierRuntime,
} from "./diagnostics";
import {
  emitEvent,
  formatStateChange,
  formatTierChange,
  formatUIAKChange,
  shouldEmitStateChange,
  shouldEmitTierChange,
  shouldEmitUIAKChange,
} from "./events";
import {
  assessTradability,
  classifyLane,
  parseExchangeInfo,
  parseTicker24h,
} from "./normalize";
import { computePromotionScore, isEligibleForDeepAnalysis } from "./promotion";
import { computeStableTop5, makeStabilizationState } from "./stabilization";

// ─── MODULE STATE ─────────────────────────────────────────────────────────────

const stabState = makeStabilizationState();
const tierHysteresis = new Map<string, { above: number; below: number }>();

// Threshold: existing snapshot is considered stale if older than this
const FREEZE_STALE_MS = 90_000;

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function getKlines(symbol: string, interval: string): BinanceKline[] {
  const cached = getCachedKlines(symbol, interval);
  return cached?.data ?? [];
}

function computeMedianVolume(snapshots: CanonicalSymbolSnapshot[]): number {
  const vols = snapshots
    .map((s) => s.market.quoteVolume24h)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  if (!vols.length) return 1_000_000;
  const mid = Math.floor(vols.length / 2);
  return vols.length % 2 ? vols[mid] : (vols[mid - 1] + vols[mid]) / 2;
}

// Apply freeze-last-good rule for a single snapshot before bulk commit.
// This mirrors the store-level guard but operates on the in-flight allSymbols map.
function applyFreezeRule(
  incoming: CanonicalSymbolSnapshot,
  existing: CanonicalSymbolSnapshot | undefined,
  store: ReturnType<typeof useEngineStore.getState>,
): CanonicalSymbolSnapshot {
  if (!existing) return incoming;

  const incomingRank = SNAPSHOT_QUALITY_RANK[incoming.snapshotQuality];
  const existingRank = SNAPSHOT_QUALITY_RANK[existing.snapshotQuality];
  const existingAge = Date.now() - existing.computedAt;
  const existingIsStale = existingAge > FREEZE_STALE_MS;

  if (incomingRank >= existingRank || existingIsStale) {
    return { ...incoming, isRevalidating: false, frozenCanonical: false };
  }

  // Freeze: keep existing canonical truth, update only market/dataTruth
  store.appendEvent({
    id: `owg-${Date.now()}-${incoming.identity.symbol}`,
    ts: Date.now(),
    type: "OVERWRITE_GUARD",
    symbol: incoming.identity.symbol,
    detail: `Overwrite guard: kept ${existing.snapshotQuality} over ${incoming.snapshotQuality} for ${incoming.identity.symbol}`,
  });

  return {
    ...existing,
    market: incoming.market,
    dataTruth: {
      ...existing.dataTruth,
      lastFetchedAt: incoming.dataTruth.lastFetchedAt,
      tickerHealth:
        incoming.dataTruth.tickerHealth === "DATA_READY"
          ? incoming.dataTruth.tickerHealth
          : existing.dataTruth.tickerHealth,
    },
    engineTruth: existing.engineTruth,
    scoringTruth: existing.scoringTruth,
    presentationTruth: {
      ...existing.presentationTruth,
      sparklineData:
        incoming.presentationTruth.sparklineData.length > 0
          ? incoming.presentationTruth.sparklineData
          : existing.presentationTruth.sparklineData,
    },
    computedAt: Date.now(),
    snapshotQuality: existing.snapshotQuality,
    generationIds: incoming.generationIds,
    isRevalidating: true,
    frozenCanonical: true,
  };
}

// ─── FULL CYCLE ───────────────────────────────────────────────────────────────

export function runFullCycle(): void {
  const store = useEngineStore.getState();
  const cycleStart = Date.now();
  const layerMs: Record<string, number> = {};

  try {
    // ── STEP 1: Parse ticker ──────────────────────────────────────────────────
    const t1 = Date.now();
    const tickerCache = getCachedTicker24h();
    if (!tickerCache?.data?.length) {
      logError(store, {
        type: "NO_TICKER",
        layer: 2,
        message: "No ticker data available",
        severity: "WARN",
      });
      return;
    }
    const tickers = parseTicker24h(JSON.stringify(tickerCache.data));
    const tickerMap = new Map(tickers.map((t) => [t.symbol, t]));

    // Bump market generation — we have fresh ticker data
    store.bumpMarketGeneration();
    const genIds = store.getCurrentGenerationIds();
    layerMs.normalize = Date.now() - t1;

    // ── STEP 2: Build/update snapshots — SEED FROM CURRENT STORE STATE ────────
    // Critical: seed each symbol from current store snapshot first.
    // This prevents fast-path upsertSymbol writes from being clobbered.
    const t2 = Date.now();
    const existingSnapshots = store.symbols;

    const allSymbols = new Map<string, CanonicalSymbolSnapshot>();
    const universeArr: CanonicalSymbolSnapshot[] = [];

    for (const [sym, ticker] of tickerMap) {
      if (!sym.endsWith("USDT")) continue;
      const existing = existingSnapshots.get(sym);
      const lane = classifyLane(sym, MACRO_SYMBOLS);
      const tradability = assessTradability(ticker);

      // Seed from current store truth (preserves fast-path updates)
      const base: CanonicalSymbolSnapshot = existing ?? {
        identity: {
          symbol: sym,
          baseAsset: sym.replace("USDT", ""),
          quoteAsset: "USDT",
          lane,
          tfMode: "MATURE",
          isNew: false,
        },
        market: {
          price: Number.parseFloat(ticker.lastPrice),
          priceChangePercent24h: Number.parseFloat(ticker.priceChangePercent),
          volume24hUSDT: Number.parseFloat(ticker.volume),
          quoteVolume24h: Number.parseFloat(ticker.quoteVolume),
          openInterest: null,
          fundingRate: null,
          bidAskSpread: null,
          lastTradeTime: ticker.closeTime,
        },
        dataTruth: {
          tickerHealth: "DATA_READY",
          klines15mHealth: "NO_DATA",
          klines5mHealth: "NO_DATA",
          klines1mHealth: "NO_DATA",
          lastFetchedAt: tickerCache.fetchedAt,
          isStale: tickerCache.isStale,
          staleSince: tickerCache.isStale ? Date.now() : null,
        },
        engineTruth: {
          releaseState: "IDLE",
          tier: "COLD",
          isEligible: tradability === "TRADABLE",
          ineligibilityReason: tradability === "TRADABLE" ? null : tradability,
          tradabilityClass: tradability,
          exitabilityScore: 0,
          lastStateTransition: null,
          stateAge: null,
          pendingState: null,
          pendingStateCount: 0,
          initialStateCommitted: false,
        },
        scoringTruth: {
          uiak: {
            tradability: 0,
            asymmetry: 0,
            accumulation: 0,
            compression: 0,
            triggerProximity: 0,
            moveWorth: 0,
            dataValidity: 0,
            total: 0,
            penalty: 0,
            band: "DISQUALIFIED",
          },
          coefficients: {
            entry: 0,
            hold: 0,
            continuation: 0,
            exit: 0,
            blowOffRisk: 0,
            entryStatus: "not_computed",
            holdStatus: "not_computed",
            continuationStatus: "not_computed",
            exitStatus: "not_computed",
            blowOffRiskStatus: "not_computed",
          },
          rankPosition: null,
          promotionScore: 0,
          invalidationTriggers: [],
          continuationShelf: false,
          exhaustionCluster: false,
          lastScoredAt: null,
        },
        presentationTruth: {
          displayLabel: sym.replace("USDT", ""),
          healthDotColor: "green",
          primaryBadge: null,
          secondaryBadge: lane === "MACRO_CORE" ? "MACRO" : null,
          tfModeLabel: "15m/5m/1m",
          reliabilityWarning: null,
          sparklineData: [],
        },
        computedAt: Date.now(),
        snapshotQuality: SnapshotQualityLevel.Q1,
        generationIds: genIds,
        isRevalidating: false,
        frozenCanonical: false,
      };

      // Update market data from fresh ticker (always safe — market fields never frozen)
      const updated: CanonicalSymbolSnapshot = {
        ...base,
        market: {
          ...base.market,
          price: Number.parseFloat(ticker.lastPrice),
          priceChangePercent24h: Number.parseFloat(ticker.priceChangePercent),
          quoteVolume24h: Number.parseFloat(ticker.quoteVolume),
          volume24hUSDT: Number.parseFloat(ticker.volume),
          lastTradeTime: ticker.closeTime,
        },
        dataTruth: {
          ...base.dataTruth,
          tickerHealth: "DATA_READY",
          lastFetchedAt: tickerCache.fetchedAt,
        },
        generationIds: {
          ...base.generationIds,
          marketGeneration: genIds.marketGeneration,
        },
        // Compute quality for this ticker-only update (klines from base)
        snapshotQuality: computeSnapshotQuality(
          "DATA_READY",
          base.dataTruth.klines1mHealth,
          base.dataTruth.klines5mHealth,
          base.dataTruth.klines15mHealth,
          0, // klines1m count unknown at this stage
          base.engineTruth.releaseState,
          base.scoringTruth.uiak.total,
          base.identity.tfMode === "EARLY_LISTING",
        ),
      };

      allSymbols.set(sym, updated);
      universeArr.push(updated);
    }
    layerMs.universe = Date.now() - t2;

    // ── STEP 3: Compute promotion scores for COLD symbols ─────────────────────
    const t3 = Date.now();
    const medianVol = computeMedianVolume(universeArr);
    const promotedSymbols = new Set<string>();

    // Track how many promoted symbols are bootstrapped (awaiting klines)
    let promotedPendingDeepAnalysis = 0;

    for (const [sym, snap] of allSymbols) {
      const ticker = tickerMap.get(sym);
      if (!ticker) continue;
      if (snap.engineTruth.tier !== "COLD") {
        promotedSymbols.add(sym);
        continue;
      }
      // promotionScore is for candidate selection ONLY — never written to scoringTruth.uiak
      const promoScore = computePromotionScore(ticker, medianVol);
      // Only update promotionScore field — not UIAK
      const withScore: CanonicalSymbolSnapshot = {
        ...snap,
        scoringTruth: { ...snap.scoringTruth, promotionScore: promoScore },
      };

      if (isEligibleForDeepAnalysis(promoScore, snap.engineTruth.tier)) {
        // FIX 2: Bootstrap tier — if promoted symbol has no klines yet, assign WARM
        // immediately in Step 3 (before processSymbol). This guarantees Stage 3 will
        // fetch klines for it on the very next cycle. Without this, the symbol stays
        // COLD, Stage 3 never fetches klines, and the pipeline is permanently starved.
        const klines1m = getKlines(sym, KLINES_1M_INTERVAL);
        const klines5m = getKlines(sym, KLINES_5M_INTERVAL);
        const hasAnyKlines = klines1m.length > 0 || klines5m.length > 0;

        if (!hasAnyKlines && snap.engineTruth.tier === "COLD") {
          // Bootstrap to WARM so Stage 3 will fetch klines for this symbol
          const bootstrapped: CanonicalSymbolSnapshot = {
            ...withScore,
            engineTruth: { ...withScore.engineTruth, tier: "WARM" },
          };
          allSymbols.set(sym, bootstrapped);
          promotedPendingDeepAnalysis++;
        } else {
          allSymbols.set(sym, withScore);
        }
        promotedSymbols.add(sym);
      } else {
        allSymbols.set(sym, withScore);
      }
    }
    layerMs.promotion = Date.now() - t3;

    // ── STEP 4: Deep analysis for HOT/WARM/CRITICAL + promoted ───────────────
    const t4 = Date.now();
    const selectedSym = store.selectedSymbol;
    const tierTransitions: Array<{
      symbol: string;
      from: TierClass;
      to: TierClass;
    }> = [];

    let fullQualityCount = 0;

    // Pipeline queue tracking counters
    let queuedAwaitingKlines = 0;
    // FIX 1: currentlyProcessing = deepAnalysisRunningCount.
    // This is the CORRECT measure of "deep analysis" activity:
    // count of symbols that entered processSymbol this cycle.
    // The old measure (tier != COLD) was wrong — tier is a POST-processSymbol result,
    // not a precondition. Symbols with no klines exit processSymbol as COLD, but they
    // were still processed (deep analysis ran). Counting processSymbol calls = ground truth.
    let currentlyProcessing = 0;
    let rejectedAfterDeepAnalysis = 0;
    // Track Q5 snapshots built THIS cycle (for incrementCanonicalSnapshotSuccess)
    let q5BuiltThisCycle = 0;
    const snapshotRejectionReasons: string[] = [];

    // ── Per-cycle counters: reset at Stage 3 start ───────────────────────────
    let cycleProcessSymbolStarted = 0;
    let cycleProcessSymbolCompleted = 0;
    let cycleCanonicalBuilt = 0;
    let cycleRejected = 0;
    const lastCycleTimestamp = new Date().toISOString();

    // promoted_rejected_before_deep_analysis:
    // RELEASE_UNIVERSE symbols with promotionScore < PROMOTION_THRESHOLD AND tier=COLD
    let promotedRejectedBeforeDeepAnalysis = 0;
    for (const [sym, snap] of allSymbols) {
      if (
        snap.identity.lane === "RELEASE_UNIVERSE" &&
        !promotedSymbols.has(sym) &&
        snap.engineTruth.tier === "COLD"
      ) {
        promotedRejectedBeforeDeepAnalysis++;
      }
    }

    // Count symbols not promoted (rejected before deep analysis = universe minus promoted)
    let rejectedBeforeDeepAnalysis = 0;
    for (const [sym, snap] of allSymbols) {
      if (
        snap.identity.lane === "RELEASE_UNIVERSE" &&
        !promotedSymbols.has(sym)
      ) {
        rejectedBeforeDeepAnalysis++;
      }
    }

    // deep_analysis_queue_size: count of symbols in promotedSymbols Set before Step 4 runs
    const deepAnalysisQueueSize = promotedSymbols.size;

    for (const sym of promotedSymbols) {
      const snap = allSymbols.get(sym);
      if (!snap) continue;
      const ticker = tickerMap.get(sym);
      const klines15m = getKlines(sym, KLINES_15M_INTERVAL);
      const klines5m = getKlines(sym, KLINES_5M_INTERVAL);
      const klines1m = getKlines(sym, KLINES_1M_INTERVAL);

      const hasKlines =
        klines5m.length > 0 || klines1m.length > 0 || klines15m.length > 0;

      // fix-1: promoted symbols with no klines are NOT silently skipped.
      // Instead: assign a promotion-score-based tier, process anyway (will yield
      // Q1/Q2 partial data), and track in queuedAwaitingKlines diagnostic.
      let currentSnap = snap;
      if (!hasKlines) {
        queuedAwaitingKlines++;
        // Assign tier based on promotion score so symbol enters non-COLD tier
        // even without klines — klines fetch will be triggered next Stage 3 cycle.
        const promoScore = snap.scoringTruth.promotionScore;
        const promoTier: TierClass =
          promoScore >= 80
            ? "CRITICAL"
            : promoScore >= 60
              ? "HOT"
              : promoScore >= 40
                ? "WARM"
                : "COLD";

        if (promoTier !== "COLD") {
          // Update tier in allSymbols so it enters HOT/WARM/CRITICAL for klines fetch
          currentSnap = {
            ...snap,
            engineTruth: { ...snap.engineTruth, tier: promoTier },
          };
          allSymbols.set(sym, currentSnap);
        }
        // Still fall through to processSymbol with empty arrays — it will produce
        // a partial snapshot (Q1 ticker-only) and patchKlinesHealth will record NO_DATA.
        // This is intentional: symbol gets canonical pipeline treatment even without klines.
      }

      const isSelected = sym === selectedSym;
      const prevSnap = existingSnapshots.get(sym);
      const prevTier = prevSnap?.engineTruth.tier ?? "COLD";
      const prevState = prevSnap?.engineTruth.releaseState ?? "IDLE";
      const prevUIAK = prevSnap?.scoringTruth.uiak.total ?? 0;

      currentlyProcessing++;
      cycleProcessSymbolStarted++;

      // processSymbol runs the FULL canonical pipeline:
      // coefficients → resolveNextState (entry engine) → computeUIAK (canonical UIAK)
      // This is the ONLY place where scoringTruth.uiak and engineTruth.releaseState are set.
      const processed = processSymbol(
        currentSnap,
        klines15m,
        klines5m,
        klines1m,
        ticker,
        isSelected,
        genIds,
      );
      cycleProcessSymbolCompleted++;

      // Apply freeze-last-good rule before storing
      const guardedProcessed = applyFreezeRule(processed, prevSnap, store);
      allSymbols.set(sym, guardedProcessed);

      // Count full quality snapshots for generation bump decision
      if (guardedProcessed.snapshotQuality >= SnapshotQualityLevel.Q4) {
        fullQualityCount++;
      }

      // Track Q5 snapshots built this cycle (canonical_snapshot_success_count)
      if (
        SNAPSHOT_QUALITY_RANK[guardedProcessed.snapshotQuality] >=
        SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q5]
      ) {
        q5BuiltThisCycle++;
        cycleCanonicalBuilt++;
      }

      // Track rejection after deep analysis (computeBlocker non-null)
      const blocker = computeBlocker(guardedProcessed);
      if (blocker) {
        rejectedAfterDeepAnalysis++;
        cycleRejected++;
        // Collect rejection reasons (capped at 10 unique entries)
        if (snapshotRejectionReasons.length < 10) {
          snapshotRejectionReasons.push(blocker);
        }
      }

      // Tier hysteresis
      const newTier = guardedProcessed.engineTruth.tier;
      if (newTier !== prevTier) {
        const h = tierHysteresis.get(sym) ?? { above: 0, below: 0 };
        const tierOrder: TierClass[] = ["COLD", "WARM", "HOT", "CRITICAL"];
        if (tierOrder.indexOf(newTier) > tierOrder.indexOf(prevTier)) {
          h.above++;
          h.below = 0;
        } else {
          h.below++;
          h.above = 0;
        }
        tierHysteresis.set(sym, h);
        if (h.above >= 3 || h.below >= 3) {
          tierTransitions.push({ symbol: sym, from: prevTier, to: newTier });
          if (shouldEmitTierChange(prevTier, newTier)) {
            emitEvent(
              store,
              "TIER_CHANGE",
              sym,
              formatTierChange(sym, prevTier, newTier),
            );
          }
        }
      } else {
        tierHysteresis.delete(sym);
      }

      // State change events
      const newState = guardedProcessed.engineTruth.releaseState;
      if (shouldEmitStateChange(prevState, newState)) {
        emitEvent(
          store,
          "STATE_CHANGE",
          sym,
          formatStateChange(sym, prevState, newState),
        );
      }

      // UIAK change events
      const newUIAK = guardedProcessed.scoringTruth.uiak.total;
      if (shouldEmitUIAKChange(prevUIAK, newUIAK)) {
        emitEvent(
          store,
          "UIAK_MATERIAL_CHANGE",
          sym,
          formatUIAKChange(sym, prevUIAK, newUIAK),
        );
      }
    }
    layerMs.deepAnalysis = Date.now() - t4;

    // Persist Q5 success count to store (cumulative, never resets across cycles)
    if (q5BuiltThisCycle > 0) {
      store.incrementCanonicalSnapshotSuccess(q5BuiltThisCycle);
    }

    // ── STEP 5: Stable Top 5 ─────────────────────────────────────────────────
    const t5 = Date.now();
    const prevTop5 = store.top5;
    const allSnapsArray = [...allSymbols.values()];

    // Adaptive mode: if zero candidates pass strict threshold for N cycles, lower threshold.
    // fix-2: adaptive mode is ONLY activated if the canonical pipeline is producing output.
    // If deepAnalysis == 0 OR q5Count == 0, adaptive mode MUST NOT activate —
    // it would mask a broken pipeline rather than genuinely signal a low-signal market.
    const strictCandidateCount = allSnapsArray.filter(
      (s) =>
        s.identity.lane === "RELEASE_UNIVERSE" &&
        s.engineTruth.isEligible &&
        s.scoringTruth.uiak.total >= TOP5_MIN_UIAK &&
        s.dataTruth.tickerHealth !== "NO_DATA" &&
        s.dataTruth.tickerHealth !== "FETCH_FAILED",
    ).length;

    // Count current deep analysis and Q5 totals to gate adaptive mode.
    // FIX 5: Use currentlyProcessing (processSymbol calls) for deepAnalysis gate,
    // NOT tier != COLD. currentlyProcessing is the ground truth for pipeline activity.
    const currentQ5Count = allSnapsArray.filter(
      (s) =>
        SNAPSHOT_QUALITY_RANK[s.snapshotQuality] >=
        SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q5],
    ).length;

    // Cumulative Q5 success count (persists across all cycles in store)
    const cumulativeQ5 = store.getCanonicalSnapshotSuccessCount();

    // Pipeline is producing output only if processSymbol ran AND at least one Q5 was ever built.
    const pipelineProducingOutput =
      currentlyProcessing > 0 && (currentQ5Count > 0 || cumulativeQ5 > 0);

    let adaptiveBlockedReason: string | null = null;
    if (!pipelineProducingOutput) {
      // FIX 5: Use the exact required message format from the spec
      adaptiveBlockedReason = `PIPELINE ALERT: ${allSnapsArray.filter((s) => s.scoringTruth.promotionScore > 35).length} promoted symbols exist but deep analysis = ${currentlyProcessing} and Q5 snapshots = ${currentQ5Count}. Promoted symbols are not entering canonical pipeline. Check rejection reasons below.`;
    }

    const adaptiveMode =
      strictCandidateCount === 0 &&
      stabState.zeroCandidateCycles >= ADAPTIVE_CYCLES_THRESHOLD &&
      pipelineProducingOutput; // FIX 5: only activate when pipeline is working (deepAnalysis>0 AND Q5 ever built)

    const effectiveThreshold = adaptiveMode ? ADAPTIVE_MIN_UIAK : TOP5_MIN_UIAK;

    const stableTop5 = computeStableTop5(
      allSnapsArray,
      prevTop5,
      stabState,
      effectiveThreshold,
    );
    layerMs.stabilize = Date.now() - t5;

    // Top 5 change event
    if (JSON.stringify(stableTop5) !== JSON.stringify(prevTop5)) {
      emitEvent(store, "TOP5_CHANGE", null, `Top5: [${stableTop5.join(", ")}]`);
    }

    // ── STEP 6: Diagnostics ──────────────────────────────────────────────────
    const t6 = Date.now();
    const uiakBreakdowns: Record<
      string,
      CanonicalSymbolSnapshot["scoringTruth"]["uiak"]
    > = {};
    const stateMapDiag: Record<
      string,
      CanonicalSymbolSnapshot["engineTruth"]["releaseState"]
    > = {};
    for (const sym of stableTop5) {
      const s = allSymbols.get(sym);
      if (s) {
        uiakBreakdowns[sym] = s.scoringTruth.uiak;
        stateMapDiag[sym] = s.engineTruth.releaseState;
      }
    }

    updateTierRuntime(store, allSnapsArray, tierTransitions);
    updateEligibilityTruth(
      store,
      allSnapsArray,
      stabState,
      adaptiveMode,
      effectiveThreshold,
      {
        queuedAwaitingKlines,
        currentlyProcessing,
        rejectedBeforeDeepAnalysis,
        rejectedAfterDeepAnalysis,
        canonicalSnapshotRejectionReasons: snapshotRejectionReasons,
        adaptiveBlockedReason,
        // 6 new required pipeline truth counters
        promotedPendingDeepAnalysis,
        promotedRejectedBeforeDeepAnalysis,
        deepAnalysisQueueSize,
        deepAnalysisRunningCount: currentlyProcessing,
        canonicalSnapshotSuccessCount: cumulativeQ5 + q5BuiltThisCycle,
        // processSymbol granular counters
        processSymbolCompleted: currentlyProcessing,
        canonicalSnapshotRejected: rejectedAfterDeepAnalysis,
        // Per-cycle counters
        cycleProcessSymbolStarted,
        cycleProcessSymbolCompleted,
        cycleCanonicalBuilt,
        cycleRejected,
        lastCycleTimestamp,
      },
    );
    updateFreshnessTruth(store, allSnapsArray);

    // ── Top 5 invalidation tracking ──────────────────────────────────────────
    // When a symbol exits the Top 5 (was in prevTop5, not in stableTop5), record why.
    const droppedFromTop5 = prevTop5.filter((s) => !stableTop5.includes(s));
    for (const sym of droppedFromTop5) {
      const snap = allSymbols.get(sym);
      if (!snap) continue;

      const uiakAtExit = snap.scoringTruth.uiak.total;
      const stateAtExit = snap.engineTruth.releaseState;
      const exitCoeff = snap.scoringTruth.coefficients.exit;
      const exitStatus = snap.scoringTruth.coefficients.exitStatus;

      let reason: string;
      if (
        stateAtExit === "EXIT_NOW" ||
        stateAtExit === "INVALIDATED" ||
        stateAtExit === "EXIT_PRESSURE"
      ) {
        reason = `State: ${stateAtExit.replace(/_/g, " ")}`;
      } else if (exitStatus === "computed" && exitCoeff >= 70) {
        reason = `ExitCoefficient ${exitCoeff} — ${stateAtExit.replace(/_/g, " ")}`;
      } else if (uiakAtExit < effectiveThreshold) {
        reason = `UIAK ${uiakAtExit} dropped below threshold ${effectiveThreshold}`;
      } else {
        reason = `Displaced from Top 5 — UIAK ${uiakAtExit}, state ${stateAtExit.replace(/_/g, " ")}`;
      }

      const record: Top5InvalidationRecord = {
        symbol: sym,
        timestamp: new Date().toISOString(),
        reason,
        uiakAtExit,
        stateAtExit,
      };
      store.appendTop5Invalidation(record);
    }

    updateRankingTruth(
      store,
      stableTop5,
      uiakBreakdowns,
      stateMapDiag,
      prevTop5,
      Object.fromEntries(stabState.entryBuffer),
    );
    layerMs.diagnostics = Date.now() - t6;

    // ── STEP 7: Update Zustand store ─────────────────────────────────────────
    // The store's setSymbols applies the monotonic overwrite guard internally.
    store.setSymbols(allSymbols);
    store.setTop5(stableTop5);

    // Bump canonicalGeneration only if we processed a meaningful number of full-quality snapshots
    if (fullQualityCount > 0) {
      store.bumpCanonicalGeneration();
    }

    // Pressure candidates: near-entry states
    const pressureCandidates = allSnapsArray
      .filter(
        (s) =>
          s.identity.lane === "RELEASE_UNIVERSE" &&
          (s.engineTruth.releaseState === "LOADED" ||
            s.engineTruth.releaseState === "ARMED" ||
            s.engineTruth.releaseState === "ENTRY_NOW"),
      )
      .map((s) => s.identity.symbol);
    store.setPressureCandidates(pressureCandidates);

    // Tier assignments
    const tierMap = new Map<string, TierClass>();
    for (const [sym, snap] of allSymbols) {
      tierMap.set(sym, snap.engineTruth.tier);
    }
    store.setTierAssignments(tierMap);

    // Increment cycle count
    store.updateRankingTruth({
      cycleCount: (store.diagnostics.rankingTruth.cycleCount ?? 0) + 1,
    });

    const totalMs = Date.now() - cycleStart;
    updateHotPathTrace(store, totalMs, allSymbols.size, layerMs);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError(store, {
      type: "CYCLE_ERROR",
      layer: 0,
      message: msg,
      severity: "ERROR",
    });
  }
}

// ─── FAST PATH (selected symbol, 5s cadence) ─────────────────────────────────
// Fast path runs processSymbol on the selected symbol immediately.
// The store's upsertSymbol applies the monotonic overwrite guard.

export function runFastPath(selectedSymbol: string): void {
  const store = useEngineStore.getState();

  try {
    const snap = store.symbols.get(selectedSymbol);
    if (!snap) return;

    const tickerCache = getCachedTicker24h();
    const tickers = tickerCache?.data
      ? parseTicker24h(JSON.stringify(tickerCache.data))
      : [];
    const ticker = tickers.find((t) => t.symbol === selectedSymbol);

    const klines15m = getKlines(selectedSymbol, KLINES_15M_INTERVAL);
    const klines5m = getKlines(selectedSymbol, KLINES_5M_INTERVAL);
    const klines1m = getKlines(selectedSymbol, KLINES_1M_INTERVAL);

    const prevState = snap.engineTruth.releaseState;
    const prevUIAK = snap.scoringTruth.uiak.total;

    const genIds = store.getCurrentGenerationIds();

    const updated = processSymbol(
      snap,
      klines15m,
      klines5m,
      klines1m,
      ticker,
      true,
      genIds,
    );

    const newState = updated.engineTruth.releaseState;
    const newUIAK = updated.scoringTruth.uiak.total;

    if (shouldEmitStateChange(prevState, newState)) {
      emitEvent(
        store,
        "STATE_CHANGE",
        selectedSymbol,
        formatStateChange(selectedSymbol, prevState, newState),
      );
    }
    if (shouldEmitUIAKChange(prevUIAK, newUIAK)) {
      emitEvent(
        store,
        "UIAK_MATERIAL_CHANGE",
        selectedSymbol,
        formatUIAKChange(selectedSymbol, prevUIAK, newUIAK),
      );
    }

    // upsertSymbol applies monotonic overwrite guard internally
    store.upsertSymbol(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError(store, {
      type: "FAST_PATH_ERROR",
      symbol: selectedSymbol,
      layer: 0,
      message: msg,
      severity: "ERROR",
    });
  }
}

// ─── EXCHANGE INFO INIT ───────────────────────────────────────────────────────
// Called once after Stage 1 to seed exchange symbols into store.

export function initExchangeSymbols(rawExchangeInfo: string): void {
  const store = useEngineStore.getState();
  const symbols = parseExchangeInfo(rawExchangeInfo);
  if (!symbols.length) return;

  store.bumpUniverseGeneration();
  const existingMap = store.symbols;
  const now = Date.now();

  for (const sym of symbols) {
    if (existingMap.has(sym.symbol)) continue; // don't overwrite
    const snap = buildCanonicalSnapshot({
      symbol: sym,
      fetchedAt: now,
      fetchFailCount: 0,
      macroSymbols: MACRO_SYMBOLS,
    });
    store.upsertSymbol(snap);
  }
  store.setInitialized(true);
}
