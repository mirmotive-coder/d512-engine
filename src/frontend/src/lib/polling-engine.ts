// ─── D512 POLLING ENGINE ─────────────────────────────────────────────────────
// Staged polling: Stage1 → Stage2 → Stage3 → Score → Rank → Stabilize
// All business logic runs in the browser. No simulation. Real data only.
//
// CANONICAL TRUTH DISCIPLINE:
// - This file NEVER writes to scoringTruth.uiak or engineTruth.releaseState directly.
// - Promotion scores (lightweight 0-100) are used for candidate selection ONLY.
// - All canonical UIAK and state resolution goes through action-manager.ts processSymbol().
// - buildSnapshot() only builds a MARKET-LAYER snapshot; all engine fields are preserved from prev.
// - Stage 3 calls processSymbol() for the full canonical pipeline.
//
// PIPELINE FIX (root cause):
// Stage 3 previously read deepSymbols from store.tierAssignments. Newly promoted symbols
// started with tier=COLD and never appeared in tierAssignments as non-COLD.
// This created a circular deadlock: must be non-COLD to get processSymbol → must get
// processSymbol to become non-COLD.
//
// Fix: Stage 3 now builds deepSymbols from BOTH:
//   a) store.tierAssignments (symbols already non-COLD from prior cycles), AND
//   b) ALL store.symbols with promotionScore >= PROMOTION_THRESHOLD (breaks the deadlock)
// This guarantees promoted symbols enter processSymbol in the SAME cycle they are promoted.

import { computeBlocker, processSymbol } from "../engine/action-manager";
import { computeSnapshotQuality } from "../engine/canonical";
import { useEngineStore } from "../store/engine";
import type {
  BinanceExchangeSymbol,
  BinanceKline,
  BinanceTicker24h,
  CanonicalSymbolSnapshot,
  DataHealthClass,
  EngineEvent,
  GenerationIds,
  HotPathTrace,
  SymbolLane,
  TFMode,
  TierClass,
  TierRuntimeEntry,
  TradabilityClass,
} from "../types/d512";
import { SNAPSHOT_QUALITY_RANK, SnapshotQualityLevel } from "../types/d512";
import {
  fetch24hrTicker,
  fetchExchangeInfo,
  fetchKlines,
  getCachedKlines,
  getCachedTicker24h,
} from "./backend-client";
import {
  ADAPTIVE_CYCLES_THRESHOLD,
  ADAPTIVE_MIN_UIAK,
  KLINES_1M_INTERVAL,
  KLINES_5M_INTERVAL,
  KLINES_15M_INTERVAL,
  KLINES_LIMIT,
  MACRO_SYMBOLS,
  MAX_BID_ASK_SPREAD_PCT,
  MIN_PRICE_USDT,
  MIN_VOLUME_24H_USDT,
  NEW_SYMBOL_AGE_MS,
  POLLING_RETRY_DELAY_MS,
  POLLING_STAGE1_INTERVAL_MS,
  POLLING_STAGE2_INTERVAL_MS,
  POLLING_STAGE3_INTERVAL_MS,
  PROMOTION_THRESHOLD,
  SPARKLINE_LENGTH,
  STABILIZATION_MIN_CYCLES,
  STABILIZATION_WINDOW_MS,
  STABLECOIN_BASES,
  TIER_CRITICAL_MIN,
  TIER_HOT_MIN,
  TIER_WARM_MIN,
  TOP5_COUNT,
  TOP5_MIN_UIAK,
  WRAPPED_EXACT_SYMBOLS,
  WRAPPED_PREFIXES,
} from "./constants";

// ─── ENGINE STATE ─────────────────────────────────────────────────────────────

interface PollingEngineState {
  running: boolean;
  stage1Timer: ReturnType<typeof setInterval> | null;
  stage2Timer: ReturnType<typeof setInterval> | null;
  stage3Timer: ReturnType<typeof setInterval> | null;
  countdownTimer: ReturnType<typeof setInterval> | null;
  stage2NextAt: number;
  cycleCount: number;
  // Stabilization buffers
  top5Buffer: Map<string, number[]>; // symbol → [uiak scores in window]
  top5WindowStart: number;
  top5CyclesInWindow: number;
  committedTop5: string[];
  // Adaptive mode tracking
  zeroCandidateCycles: number; // consecutive cycles with 0 symbols passing strict threshold
  // Stage 1 fail-fast tracking
  stage1ConsecutiveFails: number;
  // ── Stage 3 pipeline truth — PERSISTED across Stage 2 scoreAndRank calls ──
  // Stage 2 calls scoreAndRank(0, 0, []) which would zero out pipeline counters.
  // We preserve the last real Stage 3 results here so Stage 2 does not clobber them.
  lastStage3ProcessSymbolStarted: number;
  lastStage3ProcessSymbolCompleted: number;
  lastStage3ProcessSymbolRejected: number;
  lastStage3Q5Built: number;
  lastStage3RejectionReasons: string[];
  lastStage3PromotedPending: number;
  lastStage3CanonicalSnapshotRejected: number;
  lastStage3DeepAnalysisQueueSize: number;
  lastStage3CompletedAt: number; // timestamp of last completed Stage 3 run
  // Safety: klinesInFlight timeout guard
  klinesInFlightSince: number; // timestamp when klinesInFlight was set true
}

const engineState: PollingEngineState = {
  running: false,
  stage1Timer: null,
  stage2Timer: null,
  stage3Timer: null,
  countdownTimer: null,
  stage2NextAt: Date.now(),
  cycleCount: 0,
  top5Buffer: new Map(),
  top5WindowStart: Date.now(),
  top5CyclesInWindow: 0,
  committedTop5: [],
  zeroCandidateCycles: 0,
  stage1ConsecutiveFails: 0,
  // Stage 3 pipeline truth — persisted so Stage 2 scoreAndRank(0) does not clobber them
  lastStage3ProcessSymbolStarted: 0,
  lastStage3ProcessSymbolCompleted: 0,
  lastStage3ProcessSymbolRejected: 0,
  lastStage3Q5Built: 0,
  lastStage3RejectionReasons: [],
  lastStage3PromotedPending: 0,
  lastStage3CanonicalSnapshotRejected: 0,
  lastStage3DeepAnalysisQueueSize: 0,
  lastStage3CompletedAt: 0,
  klinesInFlightSince: 0,
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function now(): number {
  return Date.now();
}

function genEventId(): string {
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function isStablecoin(baseAsset: string): boolean {
  return (STABLECOIN_BASES as readonly string[]).includes(
    baseAsset.toUpperCase(),
  );
}

function isWrapped(baseAsset: string): boolean {
  // Check exact wrapped symbol list (full symbol match e.g. WBTCUSDT)
  const sym = `${baseAsset.toUpperCase()}USDT`;
  if ((WRAPPED_EXACT_SYMBOLS as readonly string[]).includes(sym)) return true;
  // Also check prefix list (currently empty — kept for forward-compatibility)
  return (WRAPPED_PREFIXES as readonly string[]).some(
    (p) => baseAsset.startsWith(p) && baseAsset.length > p.length,
  );
}

function classifyLane(sym: BinanceExchangeSymbol): SymbolLane {
  const base = sym.baseAsset.toUpperCase();
  if ((MACRO_SYMBOLS as readonly string[]).includes(sym.symbol))
    return "MACRO_CORE";
  if (isStablecoin(base) || isWrapped(base)) return "EXCLUDED";
  return "RELEASE_UNIVERSE";
}

function classifyTradability(
  ticker: BinanceTicker24h | null,
  lane: SymbolLane,
): TradabilityClass {
  if (lane === "EXCLUDED") return "STABLECOIN";
  if (!ticker) return "INVALID";
  const price = Number.parseFloat(ticker.lastPrice);
  if (price < MIN_PRICE_USDT) return "INVALID";
  const vol = Number.parseFloat(ticker.quoteVolume);
  if (vol < MIN_VOLUME_24H_USDT) return "THIN";
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  if (bid > 0 && ask > 0) {
    const spreadPct = ((ask - bid) / bid) * 100;
    if (spreadPct > MAX_BID_ASK_SPREAD_PCT) return "ILLIQUID";
  }
  return "TRADABLE";
}

function computeExitabilityScore(ticker: BinanceTicker24h | null): number {
  if (!ticker) return 0;
  const vol = Number.parseFloat(ticker.quoteVolume);
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  const spread = bid > 0 && ask > 0 ? ((ask - bid) / bid) * 100 : 5;
  const volScore = Math.min(100, (vol / 50_000_000) * 100);
  const spreadScore = Math.max(0, 100 - spread * 20);
  return Math.round(volScore * 0.6 + spreadScore * 0.4);
}

// ─── LIGHTWEIGHT PROMOTION SCORE ─────────────────────────────────────────────
// Used for candidate selection ONLY — NEVER written to scoringTruth.uiak.
// These functions serve the discovery/promotion layer only.

function computePromotionScore(
  ticker: BinanceTicker24h,
  lane: SymbolLane,
): number {
  if (lane === "EXCLUDED" || lane === "MACRO_CORE") return 0;
  const vol = Number.parseFloat(ticker.quoteVolume);
  const pct = Math.abs(Number.parseFloat(ticker.priceChangePercent));
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  const spread = bid > 0 && ask > 0 ? ((ask - bid) / bid) * 100 : 99;
  const volScore = Math.min(40, (vol / 50_000_000) * 40);
  const pctScore = Math.min(30, pct * 5);
  const spreadPenalty = spread > 0.3 ? -20 : 0;
  return Math.max(0, Math.round(volScore + pctScore + spreadPenalty));
}

// ─── PRESENTATION ─────────────────────────────────────────────────────────────

function resolveHealthDotColor(
  tradability: TradabilityClass,
  state: CanonicalSymbolSnapshot["engineTruth"]["releaseState"],
): CanonicalSymbolSnapshot["presentationTruth"]["healthDotColor"] {
  if (tradability !== "TRADABLE") return "gray";
  if (state === "ENTRY_NOW" || state === "IGNITION" || state === "EXIT_NOW")
    return "red";
  if (
    state === "ARMED" ||
    state === "LOADED" ||
    state === "SECONDARY_IGNITION" ||
    state === "ACCUMULATING" ||
    state === "COMPRESSING" ||
    state === "EXPANSION_ACTIVE"
  )
    return "yellow";
  return "green";
}

function resolveBadge(
  state: CanonicalSymbolSnapshot["engineTruth"]["releaseState"],
): string | null {
  const badges: Partial<Record<typeof state, string>> = {
    ENTRY_NOW: "ENTRY_NOW",
    ARMED: "ARMED",
    LOADED: "LOADED",
    IGNITION: "IGNITION",
    SECONDARY_IGNITION: "2ND IGNITION",
    EXPANSION_ACTIVE: "EXPANSION",
    CONTINUATION_BUILD: "CONTINUATION",
    PARABOLIC: "PARABOLIC",
    BLOW_OFF_RISK: "BLOW-OFF",
    EXHAUST_RISK: "EXHAUSTING",
    EXIT_PRESSURE: "EXIT PRESSURE",
    EXIT_NOW: "EXIT NOW",
    INVALIDATED: "INVALIDATED",
    COMPRESSING: "COMPRESSING",
    ACCUMULATING: "ACCUMULATING",
  };
  return badges[state] ?? null;
}

// ─── KLINES HEALTH FROM CACHE ─────────────────────────────────────────────────
// Derives DataHealthClass by reading the klines cache directly.
// Stage 2 MUST NOT make klines API calls — only read from the existing cache.
// Stage 3 fetches klines and populates the cache; Stage 2 reads those cached values.
//
// Stale threshold: 2 × Stage3 interval (10s) with a 120s max = any klines fetched
// within the last 120s are DATA_READY; older entries are DATA_STALE; no entry = NO_DATA.
const KLINES_STALE_THRESHOLD_MS = 120_000; // 2 minutes

function deriveKlinesHealthFromCache(
  symbol: string,
  interval: string,
): DataHealthClass {
  const entry = getCachedKlines(symbol, interval);
  if (!entry) return "NO_DATA";
  const age = now() - entry.fetchedAt;
  if (entry.isStale || age > KLINES_STALE_THRESHOLD_MS) return "DATA_STALE";
  return "DATA_READY";
}

// ─── BUILD MARKET-LAYER SNAPSHOT ─────────────────────────────────────────────
// IMPORTANT: This function only updates market, dataTruth, and identity fields.
// It PRESERVES all engine/scoring truth from prevSnapshot.
// It NEVER writes to scoringTruth.uiak or engineTruth.releaseState.
// Only promotionScore (used for candidate selection) may be updated in scoringTruth.
//
// KLINES HEALTH FIX: klines*Health is now read from the klines cache on every call.
// Previously these fields were copied from prevSnapshot unchanged, causing Stage 2
// to permanently freeze klines health at NO_DATA even after Stage 3 fetched them.
// Now Stage 2 always reflects the true cache state without making new API calls.

function buildMarketSnapshot(
  sym: BinanceExchangeSymbol,
  ticker: BinanceTicker24h | null,
  prevSnapshot: CanonicalSymbolSnapshot | null,
  fetchedAt: number,
  generationIds: GenerationIds,
): CanonicalSymbolSnapshot {
  const lane = classifyLane(sym);
  const tradability = classifyTradability(ticker, lane);
  const exitabilityScore = computeExitabilityScore(ticker);
  const isNew = now() - sym.onboardDate < NEW_SYMBOL_AGE_MS;
  const tfMode: TFMode = isNew ? "EARLY_LISTING" : "MATURE";

  // Data health — no klines at this stage
  const tickerHealth: DataHealthClass = ticker ? "DATA_READY" : "NO_DATA";

  // Klines health — read from cache, NOT copied from prevSnapshot.
  // This ensures Stage 2 always reflects what Stage 3 actually fetched,
  // instead of permanently freezing klines health at the last snapshot value.
  const klines1mHealth = deriveKlinesHealthFromCache(sym.symbol, "1m");
  const klines5mHealth = deriveKlinesHealthFromCache(sym.symbol, "5m");
  const klines15mHealth = deriveKlinesHealthFromCache(sym.symbol, "15m");

  // Market fields only
  const market = {
    price: ticker ? Number.parseFloat(ticker.lastPrice) : 0,
    priceChangePercent24h: ticker
      ? Number.parseFloat(ticker.priceChangePercent)
      : 0,
    volume24hUSDT: ticker ? Number.parseFloat(ticker.volume) : 0,
    quoteVolume24h: ticker ? Number.parseFloat(ticker.quoteVolume) : 0,
    openInterest: null,
    fundingRate: null,
    bidAskSpread:
      ticker && Number.parseFloat(ticker.bidPrice) > 0
        ? Number.parseFloat(ticker.askPrice) -
          Number.parseFloat(ticker.bidPrice)
        : null,
    lastTradeTime: ticker ? ticker.closeTime : null,
  };

  // Promotion score for candidate selection ONLY — never written to uiak
  const promotionScore =
    ticker && lane === "RELEASE_UNIVERSE"
      ? computePromotionScore(ticker, lane)
      : 0;

  // If we have a previous snapshot, preserve all canonical truth
  if (prevSnapshot) {
    const prevState = prevSnapshot.engineTruth.releaseState;
    const healthDotColor = resolveHealthDotColor(tradability, prevState);
    const primaryBadge = resolveBadge(prevState);

    // Recompute quality with latest dataTruth.
    // processSymbolRan = lastScoredAt is not null (processSymbol has run before)
    const prevProcessSymbolRan =
      prevSnapshot.scoringTruth.lastScoredAt !== null;
    const snapshotQuality = computeSnapshotQuality(
      tickerHealth,
      klines1mHealth,
      klines5mHealth,
      klines15mHealth,
      0,
      prevState,
      prevSnapshot.scoringTruth.uiak.total,
      prevSnapshot.identity.tfMode === "EARLY_LISTING",
      prevProcessSymbolRan,
    );

    return {
      ...prevSnapshot,
      identity: {
        ...prevSnapshot.identity,
        tfMode,
        isNew,
      },
      market,
      dataTruth: {
        ...prevSnapshot.dataTruth,
        tickerHealth,
        klines1mHealth,
        klines5mHealth,
        klines15mHealth,
        lastFetchedAt: fetchedAt,
      },
      engineTruth: {
        ...prevSnapshot.engineTruth,
        tradabilityClass: tradability,
        exitabilityScore,
        isEligible:
          tradability === "TRADABLE" &&
          (tickerHealth as string) !== "NO_DATA" &&
          (tickerHealth as string) !== "FETCH_FAILED" &&
          lane !== "EXCLUDED",
      },
      // PRESERVE canonical uiak — only update promotionScore for candidate selection
      scoringTruth: {
        ...prevSnapshot.scoringTruth,
        promotionScore,
      },
      presentationTruth: {
        ...prevSnapshot.presentationTruth,
        healthDotColor,
        primaryBadge,
        reliabilityWarning: prevSnapshot.dataTruth.isStale
          ? "Data stale"
          : tfMode === "EARLY_LISTING"
            ? "New listing — limited data reliability"
            : null,
      },
      computedAt: now(),
      snapshotQuality,
      generationIds: { ...prevSnapshot.generationIds, ...generationIds },
      // Preserve revalidating/frozen flags — only processSymbol can clear them
      isRevalidating: prevSnapshot.isRevalidating,
      frozenCanonical: prevSnapshot.frozenCanonical,
    };
  }

  // No previous snapshot — create a minimal placeholder
  // Engine/scoring truth will be filled by processSymbol in Stage 3
  const snapshotQuality = ticker
    ? SnapshotQualityLevel.Q1
    : SnapshotQualityLevel.Q0;

  return {
    identity: {
      symbol: sym.symbol,
      baseAsset: sym.baseAsset,
      quoteAsset: sym.quoteAsset,
      lane,
      tfMode,
      isNew,
    },
    market,
    dataTruth: {
      tickerHealth,
      klines15mHealth,
      klines5mHealth,
      klines1mHealth,
      lastFetchedAt: fetchedAt,
      isStale: false,
      staleSince: null,
    },
    engineTruth: {
      releaseState: "IDLE",
      tier: "COLD",
      isEligible:
        tradability === "TRADABLE" &&
        tickerHealth !== "NO_DATA" &&
        lane !== "EXCLUDED",
      ineligibilityReason:
        tradability === "TRADABLE" ? null : `Not tradable: ${tradability}`,
      tradabilityClass: tradability,
      exitabilityScore,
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
      promotionScore,
      invalidationTriggers: [],
      continuationShelf: false,
      exhaustionCluster: false,
      lastScoredAt: null,
    },
    presentationTruth: {
      displayLabel: sym.symbol.replace("USDT", ""),
      healthDotColor: resolveHealthDotColor(tradability, "IDLE"),
      primaryBadge: null,
      secondaryBadge: lane === "MACRO_CORE" ? "MACRO" : null,
      tfModeLabel: tfMode === "EARLY_LISTING" ? "EARLY" : "MATURE",
      reliabilityWarning:
        tfMode === "EARLY_LISTING"
          ? "New listing — limited data reliability"
          : null,
      sparklineData: [],
    },
    computedAt: now(),
    snapshotQuality,
    generationIds,
    isRevalidating: false,
    frozenCanonical: false,
  };
}

// ─── TOP5 STABILIZATION ───────────────────────────────────────────────────────

function stabilizeTop5(
  candidates: Array<{ symbol: string; uiak: number }>,
  _currentCycle: number,
  effectiveThreshold: number,
): string[] {
  const windowElapsed = now() - engineState.top5WindowStart;

  // Reset window if expired
  if (windowElapsed > STABILIZATION_WINDOW_MS) {
    engineState.top5Buffer.clear();
    engineState.top5WindowStart = now();
    engineState.top5CyclesInWindow = 0;
  }

  engineState.top5CyclesInWindow++;

  // Accumulate scores into buffer
  for (const { symbol, uiak } of candidates) {
    const arr = engineState.top5Buffer.get(symbol) ?? [];
    arr.push(uiak);
    engineState.top5Buffer.set(symbol, arr);
  }

  // Need minimum cycles in window before committing
  if (engineState.top5CyclesInWindow < STABILIZATION_MIN_CYCLES) {
    return engineState.committedTop5;
  }

  // Score by average UIAK within window, filter below active threshold
  const scored: Array<{ symbol: string; avgUiak: number }> = [];
  for (const [symbol, scores] of engineState.top5Buffer) {
    const avg = scores.reduce((s, v) => s + v, 0) / scores.length;
    if (avg >= effectiveThreshold) {
      scored.push({ symbol, avgUiak: avg });
    }
  }

  scored.sort((a, b) => b.avgUiak - a.avgUiak);
  const newTop5 = scored.slice(0, TOP5_COUNT).map((s) => s.symbol);

  // Only update committed if there's a real shift
  if (JSON.stringify(newTop5) !== JSON.stringify(engineState.committedTop5)) {
    const store = useEngineStore.getState();
    const prev = new Set(engineState.committedTop5);
    const next = new Set(newTop5);
    const added = newTop5.filter((s) => !prev.has(s));
    const dropped = engineState.committedTop5.filter((s) => !next.has(s));
    store.updateRankingTruth({
      droppedThisCycle: dropped,
      addedThisCycle: added,
      lastStabilizationAt: now(),
    });
    engineState.committedTop5 = newTop5;
  }

  return engineState.committedTop5;
}

// ─── STAGE 3: KLINES FETCH ────────────────────────────────────────────────────
// PIPELINE FIX: deepSymbols is now built from BOTH:
//   a) store.tierAssignments (symbols already non-COLD from prior cycles)
//   b) ALL symbols with promotionScore >= PROMOTION_THRESHOLD (breaks circular deadlock)
// This guarantees promoted symbols enter processSymbol in the SAME cycle they are promoted.
//
// COUNTER PERSISTENCE FIX:
// Stage 2 calls scoreAndRank(0, 0, []) which would zero-out the pipeline counters.
// We persist the last Stage 3 results in engineState so that Stage 2's lightweight
// scoreAndRank call uses the REAL Stage 3 counters instead of zeros.
// This means diagnostics always show the truth from the last completed Stage 3 run.

let klinesInFlight = false;
// Safety timeout: if klinesInFlight is set and Stage 3 hasn't completed after
// this many ms, force-release the lock so the next timer tick can proceed.
const KLINES_IN_FLIGHT_TIMEOUT_MS = 120_000; // 2 minutes max

async function runStage3(): Promise<void> {
  // Safety: release lock if it's been held too long (indicates a silent failure/hang)
  if (klinesInFlight) {
    const heldMs = now() - engineState.klinesInFlightSince;
    if (heldMs > KLINES_IN_FLIGHT_TIMEOUT_MS) {
      console.warn(
        `[D512 Stage3] klinesInFlight lock held for ${heldMs}ms — force releasing`,
      );
      klinesInFlight = false;
    } else {
      // Still in flight and within timeout — skip this tick
      return;
    }
  }
  klinesInFlight = true;
  engineState.klinesInFlightSince = now();

  const store = useEngineStore.getState();
  const t0 = now();

  // ── Build deepSymbols — PIPELINE FIX ─────────────────────────────────────
  // Old approach: only tier != COLD from store.tierAssignments → circular deadlock
  // New approach: union of (tier != COLD) AND (promotionScore >= threshold)
  // This guarantees newly promoted symbols always enter processSymbol.

  const deepSymbols = new Set<string>();

  // a) Symbols already in non-COLD tier from prior cycles
  const tierAssignments = store.tierAssignments;
  for (const [sym, tier] of tierAssignments) {
    if (tier === "CRITICAL" || tier === "HOT" || tier === "WARM") {
      deepSymbols.add(sym);
    }
  }

  // b) ALL symbols with promotionScore >= PROMOTION_THRESHOLD — BREAKS THE DEADLOCK
  // These are the newly promoted symbols that haven't been processed yet.
  // Without this, they stay COLD forever (processSymbol never called for them).
  for (const [sym, snap] of store.symbols) {
    if (
      snap.identity.lane === "RELEASE_UNIVERSE" &&
      snap.scoringTruth.promotionScore >= PROMOTION_THRESHOLD &&
      snap.engineTruth.isEligible
    ) {
      deepSymbols.add(sym);
    }
  }

  // c) Always include macro core
  for (const sym of MACRO_SYMBOLS) deepSymbols.add(sym);

  // d) Always include selected symbol
  if (store.selectedSymbol) deepSymbols.add(store.selectedSymbol);

  const symbolList = Array.from(deepSymbols);

  store.setPollingStatus({ stage: "STAGE3" });
  // Mark Stage 3 in_progress on first run
  {
    const s = store.initState;
    if (
      s.stages[2].status === "in_progress" ||
      s.stages[2].status === "pending"
    ) {
      store.setInitStage(3, "in_progress");
    }
  }

  const klinesFetchHealth = store.diagnostics.fetchHealth.find(
    (h) => h.endpoint === "klines",
  );
  const klinesFetchStart = now();

  let fetchedCount = 0;
  let failCount = 0;
  // ── Pipeline truth counters ──────────────────────────────────────────────
  // processSymbolStarted: incremented BEFORE calling processSymbol
  // processSymbolCompleted: incremented AFTER processSymbol returns (no exception)
  // processSymbolRejected: completed but result did NOT produce Q5 snapshot
  // canonicalSnapshotBuilt: result DID produce Q5 snapshot (= q5BuiltThisCycle)
  // canonicalSnapshotRejected: processSymbolCompleted - canonicalSnapshotBuilt
  // promotedPendingProcess: symbols entering Stage 3 via promotion path (score >= threshold)
  let processSymbolStarted = 0;
  let processSymbolCompleted = 0;
  let processSymbolRejected = 0;
  let q5BuiltThisCycle = 0;
  let promotedPendingProcess = 0;
  const rejectionReasons: string[] = [];

  // Count symbols entering Stage 3 due to promotion score (not just tier assignment).
  // These are the "pending process" symbols — promoted but not yet in a non-COLD tier.
  for (const symbol of symbolList) {
    const snap = store.symbols.get(symbol);
    if (
      snap &&
      snap.identity.lane === "RELEASE_UNIVERSE" &&
      snap.scoringTruth.promotionScore >= PROMOTION_THRESHOLD &&
      snap.engineTruth.tier === "COLD"
    ) {
      promotedPendingProcess++;
    }
  }

  const deepAnalysisQueueSize = symbolList.length; // total symbols queued for processing

  const genIds = store.getCurrentGenerationIds();

  // ── Concurrent klines fetch with controlled parallelism ──────────────────
  // Sequential fetch for 44+ symbols × 3 intervals each = ~130 requests at
  // 200-400ms each = 26-52 seconds per Stage 3 cycle. This keeps klinesInFlight=true
  // the entire time, starving subsequent Stage 3 ticks.
  //
  // Fix: process symbols in parallel batches of STAGE3_CONCURRENCY.
  // Each batch fetches all intervals for its symbols concurrently, then calls
  // processSymbol. Errors are caught per-symbol (not per-batch) so one failure
  // does not abort other symbols.
  const STAGE3_CONCURRENCY = 5; // symbols processed in parallel per batch

  async function processOneSymbol(symbol: string): Promise<void> {
    // CRITICAL: always fetch the latest snapshot from the store — NOT the stale
    // outer `store` reference captured at Stage 3 start. Stage 2 may have updated
    // snapshots between Stage 3's start and this symbol's turn in the batch.
    const liveStore = useEngineStore.getState();
    const prevSnap = liveStore.symbols.get(symbol);
    if (!prevSnap) return;

    const tfMode = prevSnap.identity.tfMode;
    const intervals =
      tfMode === "MATURE"
        ? [KLINES_15M_INTERVAL, KLINES_5M_INTERVAL, KLINES_1M_INTERVAL]
        : [KLINES_5M_INTERVAL, KLINES_1M_INTERVAL];

    const results = await Promise.all(
      intervals.map((interval) => fetchKlines(symbol, interval, KLINES_LIMIT)),
    );

    const klines15m = tfMode === "MATURE" ? (results[0].klines ?? []) : [];
    const klines5m =
      tfMode === "MATURE"
        ? (results[1].klines ?? [])
        : (results[0].klines ?? []);
    const klines1m =
      tfMode === "MATURE"
        ? (results[2].klines ?? [])
        : (results[1].klines ?? []);

    const tickerCache = getCachedTicker24h();
    const tickerRaw =
      tickerCache?.data?.find((t) => t.symbol === symbol) ?? undefined;

    processSymbolStarted++;
    console.debug(
      `[D512 Stage3] processSymbol START: ${symbol} (${processSymbolStarted}/${symbolList.length})`,
    );

    // Re-fetch store state after async klines fetch — in case Stage 2 updated in the meantime
    const currentStore = useEngineStore.getState();
    const updated = processSymbol(
      prevSnap,
      klines15m,
      klines5m,
      klines1m,
      tickerRaw,
      symbol === currentStore.selectedSymbol,
      genIds,
    );
    processSymbolCompleted++;

    const isQ5 =
      SNAPSHOT_QUALITY_RANK[updated.snapshotQuality] >=
      SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q5];

    // Safety net: ensure blockerReason is always set on the snapshot before storing.
    // action-manager should already set this, but we enforce it here as a backstop.
    // For non-IDLE active states, blockerReason should be null (set by action-manager).
    let finalSnapshot = updated;
    if (updated.engineTruth.blockerReason === undefined) {
      const blocker = computeBlocker(updated);
      finalSnapshot = {
        ...updated,
        engineTruth: { ...updated.engineTruth, blockerReason: blocker },
      };
    }

    if (isQ5) {
      q5BuiltThisCycle++;
    } else {
      processSymbolRejected++;
      // Use blockerReason already on the snapshot for rejection reason tracking
      const blocker =
        finalSnapshot.engineTruth.blockerReason ??
        computeBlocker(finalSnapshot);
      if (blocker && rejectionReasons.length < 20) {
        rejectionReasons.push(blocker);
      }
    }

    currentStore.upsertSymbol(finalSnapshot);
    currentStore.setTierAssignment(symbol, finalSnapshot.engineTruth.tier);
    fetchedCount++;
  }

  // Process in concurrent batches
  for (let i = 0; i < symbolList.length; i += STAGE3_CONCURRENCY) {
    const batch = symbolList.slice(i, i + STAGE3_CONCURRENCY);
    await Promise.all(
      batch.map(async (symbol) => {
        try {
          await processOneSymbol(symbol);
        } catch (err) {
          failCount++;
          const msg = err instanceof Error ? err.message : "Unknown";
          store.appendError("Stage3", `${symbol}: ${msg}`);
        }
      }),
    );
  }

  // Derive: canonicalSnapshotRejected = processSymbolCompleted - q5BuiltThisCycle
  const canonicalSnapshotRejected = processSymbolCompleted - q5BuiltThisCycle;

  // Persist Q5 success count to store (cumulative, never resets across cycles)
  if (q5BuiltThisCycle > 0) {
    store.incrementCanonicalSnapshotSuccess(q5BuiltThisCycle);
  }

  // Update klines fetch health
  const klinesLatency = now() - klinesFetchStart;
  store.updateFetchHealth({
    endpoint: "klines",
    lastAttempt: klinesFetchStart,
    lastSuccess:
      failCount === 0 ? now() : (klinesFetchHealth?.lastSuccess ?? null),
    lastError: failCount > 0 ? `${failCount} symbols failed` : null,
    successCount: (klinesFetchHealth?.successCount ?? 0) + fetchedCount,
    failCount: (klinesFetchHealth?.failCount ?? 0) + failCount,
    consecutiveFails:
      failCount > 0 ? (klinesFetchHealth?.consecutiveFails ?? 0) + 1 : 0,
    latencyMs: klinesLatency,
  });

  const trace: HotPathTrace = {
    ts: t0,
    phase: "STAGE3",
    durationMs: now() - t0,
    symbolsProcessed: fetchedCount,
    detail: `Klines fetched for ${fetchedCount}/${symbolList.length} deep symbols (${failCount} failed). processSymbol started=${processSymbolStarted} completed=${processSymbolCompleted} rejected=${processSymbolRejected}. Q5 built=${q5BuiltThisCycle}.`,
  };
  store.appendHotPathTrace(trace);

  // Mark Stage 3 success, Stage 4 starts (canonical snapshot build)
  {
    const s = store.initState;
    if (s.stages[2].status === "in_progress") {
      store.setInitStage(3, "success");
      store.setInitStage(4, "in_progress");
    }
  }

  // Re-score and re-rank after klines update — pass isFromStage3=true so counters are not clobbered
  await scoreAndRank(
    processSymbolStarted,
    q5BuiltThisCycle,
    rejectionReasons,
    promotedPendingProcess,
    processSymbolCompleted,
    processSymbolRejected,
    canonicalSnapshotRejected,
    deepAnalysisQueueSize,
    true, // isFromStage3 — use real counters, not persisted Stage 2 fallback
  );

  // ── PERSIST Stage 3 counters so Stage 2 scoreAndRank(0) does not clobber them ──
  // Stage 2 calls scoreAndRank(0, 0, []) on every ticker cycle, which would reset
  // the pipeline counters to 0. By persisting here, the counters reflect the
  // truth from the LAST completed Stage 3 run even between Stage 3 cycles.
  engineState.lastStage3ProcessSymbolStarted = processSymbolStarted;
  engineState.lastStage3ProcessSymbolCompleted = processSymbolCompleted;
  engineState.lastStage3ProcessSymbolRejected = processSymbolRejected;
  engineState.lastStage3Q5Built = q5BuiltThisCycle;
  engineState.lastStage3RejectionReasons = rejectionReasons;
  engineState.lastStage3PromotedPending = promotedPendingProcess;
  engineState.lastStage3CanonicalSnapshotRejected = canonicalSnapshotRejected;
  engineState.lastStage3DeepAnalysisQueueSize = deepAnalysisQueueSize;
  engineState.lastStage3CompletedAt = now();

  klinesInFlight = false;
}

// ─── SCORE AND RANK ───────────────────────────────────────────────────────────

async function scoreAndRank(
  deepAnalysisRunningCount = 0,
  q5BuiltThisCycle = 0,
  rejectionReasons: string[] = [],
  promotedPendingProcess = 0,
  processSymbolCompleted = 0,
  processSymbolRejected = 0,
  canonicalSnapshotRejected = 0,
  deepAnalysisQueueSize = 0,
  isFromStage3 = false, // explicit flag: Stage 3 passes true, Stage 2 passes false (default)
): Promise<void> {
  const store = useEngineStore.getState();
  const t0 = now();

  store.setPollingStatus({ stage: "SCORING" });

  // ── COUNTER PERSISTENCE: use last Stage 3 results when called from Stage 2 ──
  // Stage 2 calls scoreAndRank(0, 0, []) which would zero-out all pipeline counters
  // visible in diagnostics. Instead, when not called from Stage 3, use persisted
  // values from the last real Stage 3 run so diagnostics stay truthful between cycles.
  const isStage2LightweightCall = !isFromStage3;
  const effectiveRunningCount = isStage2LightweightCall
    ? engineState.lastStage3ProcessSymbolStarted
    : deepAnalysisRunningCount;
  const effectiveQ5Built = isStage2LightweightCall
    ? engineState.lastStage3Q5Built
    : q5BuiltThisCycle;
  const effectiveRejectionReasons = isStage2LightweightCall
    ? engineState.lastStage3RejectionReasons
    : rejectionReasons;
  const effectivePromotedPending = isStage2LightweightCall
    ? engineState.lastStage3PromotedPending
    : promotedPendingProcess;
  const effectiveProcessSymbolCompleted = isStage2LightweightCall
    ? engineState.lastStage3ProcessSymbolCompleted
    : processSymbolCompleted;
  const effectiveProcessSymbolRejected = isStage2LightweightCall
    ? engineState.lastStage3ProcessSymbolRejected
    : processSymbolRejected;
  const effectiveCanonicalSnapshotRejected = isStage2LightweightCall
    ? engineState.lastStage3CanonicalSnapshotRejected
    : canonicalSnapshotRejected;
  const effectiveDeepAnalysisQueueSize = isStage2LightweightCall
    ? engineState.lastStage3DeepAnalysisQueueSize
    : deepAnalysisQueueSize;

  // Cumulative Q5 success count (persists across all cycles in store)
  const cumulativeQ5 = store.getCanonicalSnapshotSuccessCount();

  // ── Adaptive threshold logic ──────────────────────────────────────────────
  // Count symbols passing the strict threshold to detect need for adaptive mode
  let strictCandidateCount = 0;
  for (const [, snap] of store.symbols) {
    if (
      snap.identity.lane === "RELEASE_UNIVERSE" &&
      snap.engineTruth.isEligible &&
      snap.scoringTruth.uiak &&
      snap.engineTruth.tradabilityClass === "TRADABLE" &&
      snap.scoringTruth.uiak.total >= TOP5_MIN_UIAK
    ) {
      strictCandidateCount++;
    }
  }

  if (strictCandidateCount === 0) {
    engineState.zeroCandidateCycles++;
  } else {
    engineState.zeroCandidateCycles = 0;
  }

  // Pipeline is producing output only if processSymbol ran AND at least one Q5
  // was ever built. Adaptive mode MUST NOT activate while pipeline is broken.
  // Use effectiveRunningCount so Stage 2 lightweight calls see the real Stage 3 truth.
  const pipelineProducingOutput =
    effectiveRunningCount > 0 && (effectiveQ5Built > 0 || cumulativeQ5 > 0);

  const adaptiveMode =
    strictCandidateCount === 0 &&
    engineState.zeroCandidateCycles >= ADAPTIVE_CYCLES_THRESHOLD &&
    pipelineProducingOutput; // gate: only activate when pipeline is working

  const effectiveThreshold = adaptiveMode ? ADAPTIVE_MIN_UIAK : TOP5_MIN_UIAK;

  const releaseSymbols: Array<{ symbol: string; uiak: number }> = [];
  const pressureSymbols: string[] = [];
  const tierMap = new Map<string, TierClass>();

  let q5Count = 0;
  let passingThresholdCount = 0;
  let promotedCount = 0;

  // Build rejection reason map from effective reasons (last Stage 3 run)
  const rejectionReasonMap: Record<string, number> = {};
  for (const r of effectiveRejectionReasons) {
    rejectionReasonMap[r] = (rejectionReasonMap[r] ?? 0) + 1;
  }

  for (const [symbol, snap] of store.symbols) {
    // Track all promoted symbols (promotion score threshold)
    if (
      snap.identity.lane === "RELEASE_UNIVERSE" &&
      snap.scoringTruth.promotionScore >= PROMOTION_THRESHOLD
    ) {
      promotedCount++;
    }

    if (snap.identity.lane !== "RELEASE_UNIVERSE") continue;
    if (
      !snap.scoringTruth.uiak ||
      snap.engineTruth.tradabilityClass !== "TRADABLE"
    )
      continue;

    const uiak = snap.scoringTruth.uiak.total;

    // Count Q5 snapshots
    if (
      SNAPSHOT_QUALITY_RANK[snap.snapshotQuality] >=
      SNAPSHOT_QUALITY_RANK[SnapshotQualityLevel.Q5]
    ) {
      q5Count++;
    }

    // Count symbols passing active threshold
    // SPEC: Top 5 may only contain symbols where processSymbol has run (lastScoredAt != null).
    // Symbols that have only been through the promotion/market-snapshot layer but never
    // entered processSymbol must NOT appear in Top 5 — no matter how high their
    // promotionScore is. This enforces the canonical pipeline gate.
    if (
      snap.engineTruth.isEligible &&
      uiak >= effectiveThreshold &&
      snap.scoringTruth.lastScoredAt !== null
    ) {
      releaseSymbols.push({ symbol, uiak });
      passingThresholdCount++;
    }

    const state = snap.engineTruth.releaseState;
    // Pressure candidates: must have non-zero UIAK and be in near-entry states
    // Never show IDLE/zero-truth symbols in pressure lane
    if (
      (state === "LOADED" || state === "ARMED" || state === "ENTRY_NOW") &&
      uiak > 0 &&
      snap.engineTruth.isEligible
    ) {
      pressureSymbols.push(symbol);
    }

    tierMap.set(symbol, snap.engineTruth.tier);
  }

  releaseSymbols.sort((a, b) => b.uiak - a.uiak);

  engineState.cycleCount++;
  const stableTop5 = stabilizeTop5(
    releaseSymbols.slice(0, 20),
    engineState.cycleCount,
    effectiveThreshold,
  );

  // Update rank positions in snapshots
  for (let i = 0; i < stableTop5.length; i++) {
    const sym = stableTop5[i];
    const snap = store.symbols.get(sym);
    if (snap) {
      store.upsertSymbol({
        ...snap,
        scoringTruth: { ...snap.scoringTruth, rankPosition: i + 1 },
      });
    }
  }

  store.setTop5(stableTop5);
  store.setPressureCandidates(pressureSymbols);
  store.setTierAssignments(tierMap);

  store.updateRankingTruth({
    cycleCount: engineState.cycleCount,
    top5: stableTop5.map((sym) => {
      const snap = store.symbols.get(sym);
      return {
        symbol: sym,
        uiak: snap?.scoringTruth.uiak.total ?? 0,
        state: snap?.engineTruth.releaseState ?? "IDLE",
      };
    }),
    candidates: releaseSymbols.slice(0, 20).map((s) => s.symbol),
  });

  // Pipeline alert: promoted symbols exist but deep analysis is 0
  // Use effectiveRunningCount (last Stage 3 real truth) to avoid false alerts
  const adaptiveBlockedReason =
    !pipelineProducingOutput && promotedCount > 0
      ? `PIPELINE ALERT: ${promotedCount} promoted symbols exist but processSymbol_started = ${effectiveRunningCount} and Q5 snapshots = ${q5Count}. Promoted symbols are not entering canonical pipeline. Check rejection reasons below.`
      : null;

  // Update eligibility with full pipeline truth — use effective* values
  store.updateEligibilityTruth({
    promoted: promotedCount,
    q5Count,
    passingThreshold: passingThresholdCount,
    adaptiveMode,
    adaptiveThreshold: effectiveThreshold,
    entryBufferCount: 0,
    // Pipeline truth counters — always reflect last Stage 3 execution (not clobbered by Stage 2 zeros)
    deepAnalysis: effectiveRunningCount,
    deepAnalysisRunningCount: effectiveRunningCount,
    deepAnalysisQueueSize: effectiveDeepAnalysisQueueSize,
    canonicalSnapshotSuccessCount: cumulativeQ5 + effectiveQ5Built,
    queuedAwaitingKlines: 0,
    currentlyProcessing: klinesInFlight ? effectiveDeepAnalysisQueueSize : 0,
    rejectedBeforeDeepAnalysis: 0,
    rejectedAfterDeepAnalysis: effectiveProcessSymbolRejected,
    canonicalSnapshotRejectionReasons: effectiveRejectionReasons,
    canonicalSnapshotRejectionReasonMap: rejectionReasonMap,
    adaptiveBlockedReason,
    promotedPendingDeepAnalysis: effectivePromotedPending,
    promotedRejectedBeforeDeepAnalysis: 0,
    processSymbolCompleted: effectiveProcessSymbolCompleted,
    canonicalSnapshotRejected: effectiveCanonicalSnapshotRejected,
    // Per-cycle counters (only written when this is a real Stage 3 call, not Stage 2 lightweight)
    ...(!isStage2LightweightCall
      ? {
          cycleProcessSymbolStarted: deepAnalysisRunningCount,
          cycleProcessSymbolCompleted: processSymbolCompleted,
          cycleCanonicalBuilt: q5BuiltThisCycle,
          cycleRejected: processSymbolRejected,
          lastCycleTimestamp: new Date().toISOString(),
        }
      : {}),
  });

  // Build tier runtime summary
  const tiers: TierClass[] = ["CRITICAL", "HOT", "WARM", "COLD"];
  const tierRuntime: TierRuntimeEntry[] = tiers.map((tier) => {
    const syms = Array.from(tierMap.entries())
      .filter(([, t]) => t === tier)
      .map(([s]) => s);
    return {
      tier,
      symbols: syms,
      count: syms.length,
      klinesFetched: tier !== "COLD",
      lastCycleMs: now() - t0,
    };
  });

  store.setTierRuntime(tierRuntime);

  const trace: HotPathTrace = {
    ts: t0,
    phase: "RANK",
    durationMs: now() - t0,
    symbolsProcessed: releaseSymbols.length,
    detail: `Ranked ${releaseSymbols.length} eligible symbols (threshold: ${effectiveThreshold}${adaptiveMode ? " ADAPTIVE" : ""}). Top5: [${stableTop5.join(", ")}]`,
  };
  store.appendHotPathTrace(trace);

  // Advance init stages 4 → 5 on first complete score cycle
  {
    const s = store.initState;
    if (s.stages[3].status === "in_progress") {
      store.setInitStage(4, "success");
      store.setInitStage(5, "in_progress");
    }
    if (
      s.stages[4].status === "in_progress" &&
      engineState.cycleCount >= STABILIZATION_MIN_CYCLES
    ) {
      store.setInitStage(5, "success");
      store.setInitOverallStatus("complete");
    }
  }
}

// ─── STAGE 2: 24HR TICKER ────────────────────────────────────────────────────

let tickerInFlight = false;

async function runStage2(): Promise<void> {
  if (tickerInFlight) return;
  tickerInFlight = true;

  const store = useEngineStore.getState();
  const t0 = now();
  const tickerFetchHealth = store.diagnostics.fetchHealth.find(
    (h) => h.endpoint === "ticker24h",
  );

  store.setPollingStatus({ stage: "STAGE2" });
  // Only mark Stage 2 in_progress when this is the first run (before init complete)
  {
    const s = store.initState;
    if (
      s.stages[1].status === "in_progress" ||
      s.stages[1].status === "pending"
    ) {
      store.setInitStage(2, "in_progress");
    }
  }
  store.updateFetchHealth({
    endpoint: "ticker24h",
    lastAttempt: t0,
    lastSuccess: tickerFetchHealth?.lastSuccess ?? null,
    lastError: null,
    successCount: tickerFetchHealth?.successCount ?? 0,
    failCount: tickerFetchHealth?.failCount ?? 0,
    consecutiveFails: tickerFetchHealth?.consecutiveFails ?? 0,
    latencyMs: null,
  });

  const result = await fetch24hrTicker();
  const latency = now() - t0;

  if (result.error && result.tickers.length === 0) {
    store.appendError("Stage2", result.error);
    store.updateFetchHealth({
      endpoint: "ticker24h",
      lastAttempt: t0,
      lastSuccess: tickerFetchHealth?.lastSuccess ?? null,
      lastError: result.error,
      successCount: tickerFetchHealth?.successCount ?? 0,
      failCount: (tickerFetchHealth?.failCount ?? 0) + 1,
      consecutiveFails: (tickerFetchHealth?.consecutiveFails ?? 0) + 1,
      latencyMs: latency,
    });
    tickerInFlight = false;
    return;
  }

  // Update fetch health
  store.updateFetchHealth({
    endpoint: "ticker24h",
    lastAttempt: t0,
    lastSuccess: now(),
    lastError: result.error,
    successCount: (tickerFetchHealth?.successCount ?? 0) + 1,
    failCount: tickerFetchHealth?.failCount ?? 0,
    consecutiveFails: 0,
    latencyMs: latency,
  });

  // Bump market generation — fresh ticker arrived
  store.bumpMarketGeneration();
  const genIds = store.getCurrentGenerationIds();

  // Build ticker map
  const tickerMap = new Map<string, BinanceTicker24h>();
  for (const ticker of result.tickers) {
    tickerMap.set(ticker.symbol, ticker);
  }

  // Get known symbols from exchangeInfo
  const currentSymbols = store.symbols;
  const newSymbolMap = new Map<string, CanonicalSymbolSnapshot>();

  let tradableCount = 0;
  let promotedCount = 0;
  let stablecoinCount = 0;
  let wrappedCount = 0;
  let thinCount = 0;
  let invalidCount = 0;

  // Process all known symbols — MARKET-LAYER only, no canonical engine recompute
  for (const [symbol, prevSnap] of currentSymbols) {
    const ticker = tickerMap.get(symbol) ?? null;
    const lane = prevSnap.identity.lane;
    const tradability = classifyTradability(ticker, lane);

    if (lane === "EXCLUDED") {
      stablecoinCount++;
      newSymbolMap.set(symbol, prevSnap);
      continue;
    }

    if (tradability === "TRADABLE") tradableCount++;
    else if (tradability === "THIN") thinCount++;
    else if (tradability === "INVALID" || tradability === "ILLIQUID")
      invalidCount++;

    // promotionScore is for candidate selection ONLY — NEVER written to scoringTruth.uiak
    const promotionScore =
      ticker && lane === "RELEASE_UNIVERSE"
        ? computePromotionScore(ticker, lane)
        : 0;

    const isPromoted =
      lane === "RELEASE_UNIVERSE" && promotionScore >= PROMOTION_THRESHOLD;
    if (isPromoted) promotedCount++;

    const symInfo: BinanceExchangeSymbol = {
      symbol,
      status: "TRADING",
      baseAsset: prevSnap.identity.baseAsset,
      quoteAsset: "USDT",
      contractType: "PERPETUAL",
      onboardDate: prevSnap.identity.isNew
        ? now() - 10 * 24 * 60 * 60 * 1000
        : now() - 90 * 24 * 60 * 60 * 1000,
    };

    // buildMarketSnapshot preserves all engine/scoring canonical truth
    const updated = buildMarketSnapshot(
      symInfo,
      ticker,
      prevSnap,
      result.fetchedAt,
      genIds,
    );
    newSymbolMap.set(symbol, updated);
  }

  // setSymbols applies monotonic overwrite guard for each symbol
  store.setSymbols(newSymbolMap);

  // ── HEARTBEAT TOUCH: ensure selected symbol computedAt advances every Stage 2 cycle ──
  // If the selected symbol exists in the store but was NOT included in this batch
  // (e.g. it has no ticker or was excluded), its computedAt is never updated and
  // the Channel B subscription in useSupervisedSession never fires → lastLiveTick stalls → DEGRADED.
  // Fix: after setSymbols, check if the selected symbol snapshot exists but was not
  // rebuilt in this batch. If so, touch its computedAt so Channel B fires.
  {
    const selectedKey = useEngineStore.getState().selectedSymbol;
    if (selectedKey) {
      const wasRebuilt = newSymbolMap.has(selectedKey);
      if (!wasRebuilt) {
        // Symbol not in universe batch — touch directly in the live store
        const liveSnap = useEngineStore.getState().symbols.get(selectedKey);
        if (liveSnap) {
          useEngineStore.getState().upsertSymbol({
            ...liveSnap,
            computedAt: now(),
          });
        }
      }
      // Symbol was rebuilt: newSymbolMap already has fresh computedAt — Channel B will fire
    }
  }

  // Update eligibility diagnostics
  store.updateEligibilityTruth({
    totalDiscovered: currentSymbols.size,
    tradable: tradableCount,
    promoted: promotedCount,
    stablecoin: stablecoinCount,
    wrapped: wrappedCount,
    thin: thinCount,
    invalid: invalidCount,
  });

  // Freshness diagnostics — ticker health
  const freshCount = Array.from(newSymbolMap.values()).filter(
    (s) => s.dataTruth.tickerHealth === "DATA_READY",
  ).length;
  const staleCount = Array.from(newSymbolMap.values()).filter(
    (s) => s.dataTruth.tickerHealth === "DATA_STALE",
  ).length;
  const noDataCount = Array.from(newSymbolMap.values()).filter(
    (s) => s.dataTruth.tickerHealth === "NO_DATA",
  ).length;

  // Freshness diagnostics — klines health (reflects actual cache state after Stage 3 fetches)
  // A symbol counts as having fresh klines if ANY timeframe has DATA_READY.
  let klinesReadyCount = 0;
  let klinesStaleCount = 0;
  let klinesNoDataCount = 0;
  for (const s of newSymbolMap.values()) {
    const d = s.dataTruth;
    if (
      d.klines1mHealth === "DATA_READY" ||
      d.klines5mHealth === "DATA_READY" ||
      d.klines15mHealth === "DATA_READY"
    ) {
      klinesReadyCount++;
    } else if (
      d.klines1mHealth === "DATA_STALE" ||
      d.klines5mHealth === "DATA_STALE" ||
      d.klines15mHealth === "DATA_STALE"
    ) {
      klinesStaleCount++;
    } else {
      klinesNoDataCount++;
    }
  }

  store.updateFreshnessTruth({
    symbolsWithFreshTicker: freshCount,
    symbolsWithStaleTicker: staleCount,
    symbolsWithNoTicker: noDataCount,
    symbolsWithFreshKlines: klinesReadyCount,
    symbolsWithStaleKlines: klinesStaleCount,
    symbolsWithNoKlines: klinesNoDataCount,
  });

  const trace: HotPathTrace = {
    ts: t0,
    phase: "STAGE2",
    durationMs: now() - t0,
    symbolsProcessed: tickerMap.size,
    detail: `Processed ${tickerMap.size} tickers. Tradable: ${tradableCount}, Promoted: ${promotedCount}`,
  };
  store.appendHotPathTrace(trace);

  // Mark Stage 2 success (only on first init pass)
  {
    const s = store.initState;
    if (s.stages[1].status === "in_progress") {
      store.setInitStage(2, "success");
      store.setInitStage(3, "in_progress");
    }
  }

  // Lightweight score after Stage2 (no klines — rough ranking only, deepAnalysis=0)
  await scoreAndRank(0, 0, []);

  engineState.stage2NextAt = now() + POLLING_STAGE2_INTERVAL_MS;
  store.setPollingStatus({
    stage: "IDLE",
    nextRefreshIn: Math.round(POLLING_STAGE2_INTERVAL_MS / 1000),
    lastFullCycleAt: now(),
    cycleCount: engineState.cycleCount,
  });

  tickerInFlight = false;
}

// ─── STAGE 1: EXCHANGE INFO ───────────────────────────────────────────────────

const STAGE1_TIMEOUT_MS = 15_000;
const STAGE1_MAX_CONSECUTIVE_FAILS = 3;

function makeTimeoutPromise(ms: number, label: string): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(
      () => reject(new Error(`Timeout after ${ms / 1000}s — ${label}`)),
      ms,
    ),
  );
}

async function runStage1(): Promise<void> {
  const store = useEngineStore.getState();
  const t0 = now();
  const exInfoHealth = store.diagnostics.fetchHealth.find(
    (h) => h.endpoint === "exchangeInfo",
  );

  store.setPollingStatus({ stage: "STAGE1" });
  store.setInitStage(1, "in_progress");
  store.setInitOverallStatus("running");

  store.updateFetchHealth({
    endpoint: "exchangeInfo",
    lastAttempt: t0,
    lastSuccess: exInfoHealth?.lastSuccess ?? null,
    lastError: null,
    successCount: exInfoHealth?.successCount ?? 0,
    failCount: exInfoHealth?.failCount ?? 0,
    consecutiveFails: exInfoHealth?.consecutiveFails ?? 0,
    latencyMs: null,
  });

  let result: Awaited<ReturnType<typeof fetchExchangeInfo>>;
  try {
    result = await Promise.race([
      fetchExchangeInfo(),
      makeTimeoutPromise(STAGE1_TIMEOUT_MS, "ExchangeInfo fetch"),
    ]);
  } catch (err) {
    const reason =
      err instanceof Error ? err.message : "Unknown error in Stage 1";
    const latency = now() - t0;
    engineState.stage1ConsecutiveFails++;

    store.appendError("Stage1", reason);
    store.setInitStage(1, "failed", reason);
    store.updateFetchHealth({
      endpoint: "exchangeInfo",
      lastAttempt: t0,
      lastSuccess: exInfoHealth?.lastSuccess ?? null,
      lastError: reason,
      successCount: exInfoHealth?.successCount ?? 0,
      failCount: (exInfoHealth?.failCount ?? 0) + 1,
      consecutiveFails: (exInfoHealth?.consecutiveFails ?? 0) + 1,
      latencyMs: latency,
    });

    if (engineState.stage1ConsecutiveFails >= STAGE1_MAX_CONSECUTIVE_FAILS) {
      const summary = `Stage 1 failed ${engineState.stage1ConsecutiveFails} consecutive times. Last reason: ${reason}`;
      store.setInitOverallStatus("failed", summary);
      store.setPollingStatus({ stage: "ERROR", errorMessage: summary });
      return;
    }

    // Retry after delay
    setTimeout(runStage1, POLLING_RETRY_DELAY_MS);
    return;
  }

  const latency = now() - t0;

  if (result.error && result.symbols.length === 0) {
    const reason = result.error;
    engineState.stage1ConsecutiveFails++;

    store.appendError("Stage1", reason);
    store.setInitStage(1, "failed", reason);
    store.updateFetchHealth({
      endpoint: "exchangeInfo",
      lastAttempt: t0,
      lastSuccess: exInfoHealth?.lastSuccess ?? null,
      lastError: reason,
      successCount: exInfoHealth?.successCount ?? 0,
      failCount: (exInfoHealth?.failCount ?? 0) + 1,
      consecutiveFails: (exInfoHealth?.consecutiveFails ?? 0) + 1,
      latencyMs: latency,
    });

    if (engineState.stage1ConsecutiveFails >= STAGE1_MAX_CONSECUTIVE_FAILS) {
      const summary = `Stage 1 failed ${engineState.stage1ConsecutiveFails} consecutive times. Last reason: ${reason}`;
      store.setInitOverallStatus("failed", summary);
      store.setPollingStatus({ stage: "ERROR", errorMessage: summary });
      return;
    }

    setTimeout(runStage1, POLLING_RETRY_DELAY_MS);
    return;
  }

  // ── SUCCESS ───────────────────────────────────────────────────────────────
  engineState.stage1ConsecutiveFails = 0;

  // Filter to active USDT perpetuals
  const activeUSDT = result.symbols.filter(
    (s) =>
      s.status === "TRADING" &&
      s.quoteAsset === "USDT" &&
      s.contractType === "PERPETUAL",
  );

  // Stage 2 starts next — mark in_progress here
  store.setInitStage(1, "success");
  store.setInitStage(2, "in_progress");

  // Bump universe generation
  store.bumpUniverseGeneration();
  const genIds = store.getCurrentGenerationIds();

  // Build initial snapshot placeholders
  const currentSymbols = store.symbols;
  const newSymbolMap = new Map<string, CanonicalSymbolSnapshot>();

  for (const sym of activeUSDT) {
    const prev = currentSymbols.get(sym.symbol) ?? null;
    if (prev) {
      newSymbolMap.set(sym.symbol, prev);
    } else {
      const placeholder = buildMarketSnapshot(
        sym,
        null,
        null,
        result.fetchedAt,
        genIds,
      );
      newSymbolMap.set(sym.symbol, placeholder);
    }
  }

  store.setSymbols(newSymbolMap);
  store.updateEligibilityTruth({
    totalDiscovered: activeUSDT.length,
    macroCore: MACRO_SYMBOLS.length,
  });

  store.updateFetchHealth({
    endpoint: "exchangeInfo",
    lastAttempt: t0,
    lastSuccess: now(),
    lastError: result.error,
    successCount: (exInfoHealth?.successCount ?? 0) + 1,
    failCount: exInfoHealth?.failCount ?? 0,
    consecutiveFails: 0,
    latencyMs: latency,
  });

  const event: EngineEvent = {
    id: genEventId(),
    ts: now(),
    type: "FETCH_RECOVERY",
    symbol: null,
    detail: `ExchangeInfo: discovered ${activeUSDT.length} active USDT perpetuals`,
  };
  store.appendEvent(event);

  const trace: HotPathTrace = {
    ts: t0,
    phase: "STAGE1",
    durationMs: now() - t0,
    symbolsProcessed: activeUSDT.length,
    detail: `Loaded ${activeUSDT.length} USDT perpetuals from exchangeInfo`,
  };
  store.appendHotPathTrace(trace);

  store.setInitialized(true);
  store.setPollingStatus({ stage: "IDLE" });

  // Immediately kick off Stage2 (which handles Stage3 init records internally)
  await runStage2();
}

// ─── COUNTDOWN TICKER ────────────────────────────────────────────────────────

function startCountdown(): void {
  if (engineState.countdownTimer) clearInterval(engineState.countdownTimer);

  engineState.countdownTimer = setInterval(() => {
    const store = useEngineStore.getState();
    const remaining = Math.max(
      0,
      Math.round((engineState.stage2NextAt - now()) / 1000),
    );
    store.setPollingStatus({ nextRefreshIn: remaining });
  }, 1000);
}

// ─── PUBLIC API ───────────────────────────────────────────────────────────────

export function startPolling(): void {
  if (engineState.running) return;
  engineState.running = true;
  engineState.stage1ConsecutiveFails = 0;

  const store = useEngineStore.getState();
  store.setPollingStatus({
    isRunning: true,
    stage: "STAGE1",
    errorMessage: null,
  });

  // Stage1: run once, then every 5 minutes
  runStage1().catch((err) => {
    store.appendError(
      "Engine",
      err instanceof Error ? err.message : "Stage1 failed",
    );
  });
  engineState.stage1Timer = setInterval(() => {
    runStage1().catch((err) => {
      store.appendError(
        "Engine",
        err instanceof Error ? err.message : "Stage1 failed",
      );
    });
  }, POLLING_STAGE1_INTERVAL_MS);

  // Stage2: every 10s
  engineState.stage2Timer = setInterval(() => {
    runStage2().catch((err) => {
      store.appendError(
        "Engine",
        err instanceof Error ? err.message : "Stage2 failed",
      );
    });
  }, POLLING_STAGE2_INTERVAL_MS);

  // Stage3: every 5s
  engineState.stage3Timer = setInterval(() => {
    runStage3().catch((err) => {
      store.appendError(
        "Engine",
        err instanceof Error ? err.message : "Stage3 failed",
      );
    });
  }, POLLING_STAGE3_INTERVAL_MS);

  startCountdown();
}

export function stopPolling(): void {
  engineState.running = false;
  if (engineState.stage1Timer) clearInterval(engineState.stage1Timer);
  if (engineState.stage2Timer) clearInterval(engineState.stage2Timer);
  if (engineState.stage3Timer) clearInterval(engineState.stage3Timer);
  if (engineState.countdownTimer) clearInterval(engineState.countdownTimer);
  engineState.stage1Timer = null;
  engineState.stage2Timer = null;
  engineState.stage3Timer = null;
  engineState.countdownTimer = null;

  useEngineStore
    .getState()
    .setPollingStatus({ isRunning: false, stage: "IDLE" });
}

export function restartPolling(): void {
  stopPolling();
  engineState.stage1ConsecutiveFails = 0;
  useEngineStore.getState().resetInitState();
  // Small delay to let store settle before restarting
  setTimeout(startPolling, 200);
}

export function getPollingStatus() {
  return useEngineStore.getState().pollingStatus;
}
