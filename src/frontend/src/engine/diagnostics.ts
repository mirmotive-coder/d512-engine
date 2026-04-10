// ─── D512 LAYER 8: DIAGNOSTICS ───────────────────────────────────────────────
// Update all 8 diagnostics sections via the Zustand store actions.

import type { useEngineStore } from "../store/engine";
import type {
  CanonicalSymbolSnapshot,
  FetchHealth,
  HotPathTrace,
  TierClass,
  UIAKScores,
} from "../types/d512";
import type { ReleaseState } from "../types/d512";
import { SNAPSHOT_QUALITY_RANK, SnapshotQualityLevel } from "../types/d512";
import type { StabilizationState } from "./stabilization";

// ─── STORE TYPE ───────────────────────────────────────────────────────────────

type Store = ReturnType<typeof useEngineStore.getState>;

// ─── HOT PATH TRACE ───────────────────────────────────────────────────────────

export function updateHotPathTrace(
  store: Pick<Store, "appendHotPathTrace">,
  cycleMs: number,
  symbolCount: number,
  layerMs: Record<string, number>,
): void {
  const trace: HotPathTrace = {
    ts: Date.now(),
    phase: "SCORE",
    durationMs: cycleMs,
    symbolsProcessed: symbolCount,
    detail: Object.entries(layerMs)
      .map(([k, v]) => `${k}=${v}ms`)
      .join(" "),
  };
  store.appendHotPathTrace(trace);
}

// ─── TIER RUNTIME ─────────────────────────────────────────────────────────────

export interface TierTransition {
  symbol: string;
  from: TierClass;
  to: TierClass;
}

export function updateTierRuntime(
  store: Pick<Store, "setTierRuntime">,
  snapshots: CanonicalSymbolSnapshot[],
  transitions: TierTransition[],
): void {
  const tiers: TierClass[] = ["CRITICAL", "HOT", "WARM", "COLD"];
  const entries = tiers.map((tier) => {
    const inTier = snapshots.filter((s) => s.engineTruth.tier === tier);
    return {
      tier,
      symbols: inTier.map((s) => s.identity.symbol),
      count: inTier.length,
      klinesFetched: tier !== "COLD",
      lastCycleMs: null,
    };
  });

  // Record transitions in event detail — not stored separately, just logged
  void transitions;

  store.setTierRuntime(entries);
}

// ─── ELIGIBILITY TRUTH ────────────────────────────────────────────────────────

interface PipelineQueueStats {
  queuedAwaitingKlines: number;
  currentlyProcessing: number;
  rejectedBeforeDeepAnalysis: number;
  rejectedAfterDeepAnalysis: number;
  canonicalSnapshotRejectionReasons: string[];
  adaptiveBlockedReason: string | null;
  // New 6 required counters
  promotedPendingDeepAnalysis: number;
  promotedRejectedBeforeDeepAnalysis: number;
  deepAnalysisQueueSize: number;
  deepAnalysisRunningCount: number;
  canonicalSnapshotSuccessCount: number;
  // processSymbol granular counters
  processSymbolCompleted: number;
  canonicalSnapshotRejected: number;
  // Per-cycle counters (reset each Stage 3)
  cycleProcessSymbolStarted: number;
  cycleProcessSymbolCompleted: number;
  cycleCanonicalBuilt: number;
  cycleRejected: number;
  lastCycleTimestamp: string;
}

export function updateEligibilityTruth(
  store: Pick<Store, "updateEligibilityTruth">,
  snapshots: CanonicalSymbolSnapshot[],
  stabState?: StabilizationState,
  adaptiveMode?: boolean,
  effectiveThreshold?: number,
  pipelineStats?: PipelineQueueStats,
): void {
  let tradable = 0;
  let promoted = 0;
  // FIX 1: deepAnalysis counts symbols that entered processSymbol (deepAnalysisRunningCount),
  // not symbols that exited with tier!=COLD. This is the correct semantic:
  // "deep analysis" = "we ran the full canonical pipeline on this symbol this cycle".
  // Tier assignment is a RESULT of deep analysis, not a precondition.
  const deepAnalysis = pipelineStats?.deepAnalysisRunningCount ?? 0;
  let excluded = 0;
  let macroCore = 0;
  let stablecoin = 0;
  let wrapped = 0;
  let thin = 0;
  let invalid = 0;
  let q5Count = 0;
  let passingThreshold = 0;

  const threshold = effectiveThreshold ?? 45;

  // Build rejection reason map from raw reasons array
  const rejectionReasonMap: Record<string, number> = {};
  for (const r of pipelineStats?.canonicalSnapshotRejectionReasons ?? []) {
    rejectionReasonMap[r] = (rejectionReasonMap[r] ?? 0) + 1;
  }

  for (const s of snapshots) {
    if (s.identity.lane === "MACRO_CORE") macroCore++;
    if (s.identity.lane === "EXCLUDED") excluded++;
    const tc = s.engineTruth.tradabilityClass;
    if (tc === "TRADABLE") tradable++;
    else if (tc === "THIN") thin++;
    else if (tc === "ILLIQUID") invalid++;
    else if (tc === "INVALID") {
      const base = s.identity.baseAsset;
      if (["USDC", "BUSD", "DAI", "TUSD", "FDUSD"].includes(base)) stablecoin++;
      else if (base.startsWith("W") || base.startsWith("CB")) wrapped++;
      else invalid++;
    }
    if (s.scoringTruth.promotionScore > 35) promoted++;

    // Q5 canonical snapshots
    if (
      SNAPSHOT_QUALITY_RANK[s.snapshotQuality] >=
      SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q5]
    ) {
      q5Count++;
    }

    // Passing active UIAK threshold (for release universe only)
    if (
      s.identity.lane === "RELEASE_UNIVERSE" &&
      s.engineTruth.isEligible &&
      s.scoringTruth.uiak.total >= threshold
    ) {
      passingThreshold++;
    }
  }

  store.updateEligibilityTruth({
    totalDiscovered: snapshots.length,
    tradable,
    promoted,
    deepAnalysis, // now = count of symbols that entered processSymbol
    excluded,
    macroCore,
    stablecoin,
    wrapped,
    thin,
    invalid,
    q5Count,
    passingThreshold,
    adaptiveMode: adaptiveMode ?? false,
    adaptiveThreshold: threshold,
    entryBufferCount: stabState ? stabState.entryBuffer.size : 0,
    queuedAwaitingKlines: pipelineStats?.queuedAwaitingKlines ?? 0,
    currentlyProcessing: pipelineStats?.currentlyProcessing ?? 0,
    rejectedBeforeDeepAnalysis: pipelineStats?.rejectedBeforeDeepAnalysis ?? 0,
    rejectedAfterDeepAnalysis: pipelineStats?.rejectedAfterDeepAnalysis ?? 0,
    canonicalSnapshotRejectionReasons:
      pipelineStats?.canonicalSnapshotRejectionReasons ?? [],
    adaptiveBlockedReason: pipelineStats?.adaptiveBlockedReason ?? null,
    // New 6 counters
    promotedPendingDeepAnalysis:
      pipelineStats?.promotedPendingDeepAnalysis ?? 0,
    promotedRejectedBeforeDeepAnalysis:
      pipelineStats?.promotedRejectedBeforeDeepAnalysis ?? 0,
    deepAnalysisQueueSize: pipelineStats?.deepAnalysisQueueSize ?? 0,
    deepAnalysisRunningCount: pipelineStats?.deepAnalysisRunningCount ?? 0,
    canonicalSnapshotSuccessCount:
      pipelineStats?.canonicalSnapshotSuccessCount ?? 0,
    canonicalSnapshotRejectionReasonMap: rejectionReasonMap,
    // processSymbol granular counters
    processSymbolCompleted: pipelineStats?.processSymbolCompleted ?? 0,
    canonicalSnapshotRejected: pipelineStats?.canonicalSnapshotRejected ?? 0,
    // Per-cycle counters
    cycleProcessSymbolStarted: pipelineStats?.cycleProcessSymbolStarted ?? 0,
    cycleProcessSymbolCompleted:
      pipelineStats?.cycleProcessSymbolCompleted ?? 0,
    cycleCanonicalBuilt: pipelineStats?.cycleCanonicalBuilt ?? 0,
    cycleRejected: pipelineStats?.cycleRejected ?? 0,
    lastCycleTimestamp: pipelineStats?.lastCycleTimestamp ?? "",
  });
}

// ─── FRESHNESS TRUTH ──────────────────────────────────────────────────────────

export function updateFreshnessTruth(
  store: Pick<Store, "updateFreshnessTruth">,
  snapshots: CanonicalSymbolSnapshot[],
): void {
  let freshTicker = 0;
  let staleTicker = 0;
  let noTicker = 0;
  let freshKlines = 0;
  let staleKlines = 0;
  let noKlines = 0;
  let oldestTicker: number | null = null;
  let oldestKline: number | null = null;
  const now = Date.now();

  for (const s of snapshots) {
    switch (s.dataTruth.tickerHealth) {
      case "DATA_READY":
      case "PARTIAL":
        freshTicker++;
        break;
      case "DATA_STALE":
        staleTicker++;
        break;
      case "NO_DATA":
      case "FETCH_FAILED":
        noTicker++;
        break;
    }

    const klineWorst = [
      s.dataTruth.klines15mHealth,
      s.dataTruth.klines5mHealth,
      s.dataTruth.klines1mHealth,
    ].some((h) => h === "NO_DATA" || h === "FETCH_FAILED")
      ? "NO_DATA"
      : [
            s.dataTruth.klines15mHealth,
            s.dataTruth.klines5mHealth,
            s.dataTruth.klines1mHealth,
          ].some((h) => h === "DATA_STALE")
        ? "DATA_STALE"
        : "DATA_READY";

    if (klineWorst === "DATA_READY") freshKlines++;
    else if (klineWorst === "DATA_STALE") staleKlines++;
    else noKlines++;

    if (s.dataTruth.lastFetchedAt !== null) {
      const age = now - s.dataTruth.lastFetchedAt;
      if (oldestTicker === null || age > oldestTicker) oldestTicker = age;
      if (klineWorst !== "NO_DATA") {
        if (oldestKline === null || age > oldestKline) oldestKline = age;
      }
    }
  }

  store.updateFreshnessTruth({
    symbolsWithFreshTicker: freshTicker,
    symbolsWithStaleTicker: staleTicker,
    symbolsWithNoTicker: noTicker,
    symbolsWithFreshKlines: freshKlines,
    symbolsWithStaleKlines: staleKlines,
    symbolsWithNoKlines: noKlines,
    oldestTickerAge: oldestTicker,
    oldestKlineAge: oldestKline,
  });
}

// ─── RANKING TRUTH ────────────────────────────────────────────────────────────

export function updateRankingTruth(
  store: Pick<Store, "updateRankingTruth">,
  top5: string[],
  uiakBreakdowns: Record<string, UIAKScores>,
  stateMap: Record<string, ReleaseState>,
  previousTop5: string[],
  hysteresisBuffers: Record<string, number>,
): void {
  const added = top5.filter((s) => !previousTop5.includes(s));
  const dropped = previousTop5.filter((s) => !top5.includes(s));
  const candidates = Object.keys(hysteresisBuffers);

  store.updateRankingTruth({
    lastStabilizationAt: Date.now(),
    top5: top5.map((sym) => ({
      symbol: sym,
      uiak: uiakBreakdowns[sym]?.total ?? 0,
      state: stateMap[sym] ?? "IDLE",
    })),
    candidates,
    droppedThisCycle: dropped,
    addedThisCycle: added,
  });
}

// ─── FETCH HEALTH ─────────────────────────────────────────────────────────────

export function updateFetchHealth(
  store: Pick<Store, "updateFetchHealth">,
  health: FetchHealth,
): void {
  store.updateFetchHealth(health);
}

// ─── ERROR LOG ────────────────────────────────────────────────────────────────

export type ErrorSeverity = "INFO" | "WARN" | "ERROR" | "CRITICAL";

export function logError(
  store: Pick<Store, "appendError">,
  error: {
    type: string;
    symbol?: string;
    layer: number;
    message: string;
    severity: ErrorSeverity;
  },
): void {
  const source = `L${error.layer}:${error.type}${error.symbol ? `:${error.symbol}` : ""}`;
  const msg = `[${error.severity}] ${error.message}`;
  store.appendError(source, msg);
}
