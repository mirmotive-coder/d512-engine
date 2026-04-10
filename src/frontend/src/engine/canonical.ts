// ─── D512 LAYER 4: CANONICAL SNAPSHOT RESOLVER ───────────────────────────────
// Construct and update the canonical symbol snapshot — the single source of
// truth for every symbol's identity, market state, data health, engine state,
// scoring, and presentation.

import { SPARKLINE_LENGTH } from "../lib/constants";
import { useEngineStore } from "../store/engine";
import type {
  BinanceExchangeSymbol,
  BinanceKline,
  BinanceTicker24h,
  CanonicalSymbolSnapshot,
  DataHealthClass,
  GenerationIds,
  SymbolDataTruth,
  SymbolEngineTruth,
  SymbolIdentity,
  SymbolMarket,
  SymbolPresentationTruth,
  SymbolScoringTruth,
} from "../types/d512";
import { SnapshotQualityLevel } from "../types/d512";
import {
  assessDataHealth,
  assessTFMode,
  assessTradability,
  classifyLane,
  isNewSymbol,
} from "./normalize";

// ─── BUILD PARAMS ─────────────────────────────────────────────────────────────

interface BuildCanonicalParams {
  symbol: BinanceExchangeSymbol;
  ticker?: BinanceTicker24h;
  klines15m?: BinanceKline[];
  klines5m?: BinanceKline[];
  klines1m?: BinanceKline[];
  existingSnapshot?: CanonicalSymbolSnapshot;
  fetchedAt: number;
  fetchFailCount: number;
  macroSymbols: readonly string[];
}

// ─── SNAPSHOT QUALITY COMPUTATION ────────────────────────────────────────────
// Q5 = "processSymbol ran and produced a canonical snapshot".
//
// SPEC FIX: UIAK and releaseState are RESULTS of processSymbol, NOT prerequisites
// for Q5. A promoted symbol that completed processSymbol MUST reach Q5 unless
// it has an explicit data failure (no ticker, no klines).
//
// Q5 requirements (canonical, from spec):
//   - identity fields complete
//   - ticker data present and healthy
//   - at least 1m klines present (5m+15m optional but NOT required for Q5)
//   - processSymbol ran: entryTruth is not null — indicated by lastScoredAt != null
//
// UIAK and releaseState must NOT gate Q5. They are downstream results.

export function computeSnapshotQuality(
  tickerHealth: DataHealthClass,
  klines1mHealth: DataHealthClass,
  klines5mHealth: DataHealthClass,
  klines15mHealth: DataHealthClass,
  klines1mCount: number,
  _releaseState: CanonicalSymbolSnapshot["engineTruth"]["releaseState"],
  _uiakTotal: number,
  isEarlyListing?: boolean,
  processSymbolRan?: boolean,
): SnapshotQualityLevel {
  const noData = (h: DataHealthClass) =>
    h === "NO_DATA" || h === "FETCH_FAILED";
  const valid = (h: DataHealthClass) => h === "DATA_READY" || h === "PARTIAL";

  // Q0: no ticker data
  if (noData(tickerHealth)) return SnapshotQualityLevel.Q0;

  // Q1: ticker only — all klines absent/failed
  const has1m = valid(klines1mHealth);
  const has5m = valid(klines5mHealth);
  const has15m = valid(klines15mHealth);

  if (!has1m && !has5m && !has15m) return SnapshotQualityLevel.Q1;

  // Q2: ticker + 1m partial (< 20 candles), 5m/15m absent
  if (has1m && klines1mCount < 20 && !has5m && !has15m)
    return SnapshotQualityLevel.Q2;

  // Q3: 1m valid + no 5m
  if (has1m && !has5m && !has15m) return SnapshotQualityLevel.Q3;

  // Q5: processSymbol ran + ticker + at least 1m + 5m present
  // SPEC: Q5 = processSymbol ran and produced a canonical snapshot.
  // If processSymbol ran (processSymbolRan=true), Q5 is immediately achieved
  // as long as ticker + 1m + 5m data are present.
  // UIAK and releaseState do NOT gate Q5 — they are results, not prerequisites.
  if (has1m && has5m && processSymbolRan === true) {
    return SnapshotQualityLevel.Q5;
  }

  // Early-listing: allow Q5 with 1m + 5m even without processSymbol flag
  // (backwards compat — early listings never have 15m data)
  if (isEarlyListing && has1m && has5m) {
    return SnapshotQualityLevel.Q5;
  }

  // Q4: data present but processSymbol has not run yet
  if (has1m && has5m) return SnapshotQualityLevel.Q4;

  // Q3 fallback: only 1m present
  return SnapshotQualityLevel.Q3;
}

// ─── BUILDER ──────────────────────────────────────────────────────────────────

export function buildCanonicalSnapshot(
  params: BuildCanonicalParams,
): CanonicalSymbolSnapshot {
  const {
    symbol,
    ticker,
    klines15m = [],
    klines5m = [],
    klines1m = [],
    existingSnapshot,
    fetchedAt,
    fetchFailCount,
    macroSymbols,
  } = params;

  const now = Date.now();

  // ── Identity (immutable after first creation) ──────────────────────────────
  const lane =
    existingSnapshot?.identity.lane ??
    classifyLane(symbol.symbol, macroSymbols);
  const tfMode = assessTFMode(
    symbol.symbol,
    {
      "15m": klines15m,
      "5m": klines5m,
      "1m": klines1m,
    },
    symbol.onboardDate,
  );

  const identity: SymbolIdentity = {
    symbol: symbol.symbol,
    baseAsset: symbol.baseAsset,
    quoteAsset: symbol.quoteAsset,
    lane,
    tfMode,
    isNew: isNewSymbol(symbol.onboardDate),
  };

  // ── Market ─────────────────────────────────────────────────────────────────
  const market: SymbolMarket = buildMarket(ticker, existingSnapshot);

  // ── DataTruth ──────────────────────────────────────────────────────────────
  const tickerHealth = assessDataHealth(
    ticker ? fetchedAt : null,
    fetchFailCount,
  );
  const k15Health = assessDataHealth(
    klines15m.length ? fetchedAt : null,
    fetchFailCount,
  );
  const k5Health = assessDataHealth(
    klines5m.length ? fetchedAt : null,
    fetchFailCount,
  );
  const k1Health = assessDataHealth(
    klines1m.length ? fetchedAt : null,
    fetchFailCount,
  );

  const overallHealth = worstHealth([
    tickerHealth,
    k15Health,
    k5Health,
    k1Health,
  ]);
  const isStale =
    overallHealth === "DATA_STALE" || overallHealth === "FETCH_FAILED";

  const dataTruth: SymbolDataTruth = {
    tickerHealth,
    klines15mHealth: k15Health,
    klines5mHealth: k5Health,
    klines1mHealth: k1Health,
    lastFetchedAt: ticker
      ? fetchedAt
      : (existingSnapshot?.dataTruth.lastFetchedAt ?? null),
    isStale,
    staleSince: isStale
      ? (existingSnapshot?.dataTruth.staleSince ?? now)
      : null,
  };

  // ── EngineTruth (scaffold — state machine + scoring will update later) ────
  const tradabilityClass = ticker
    ? assessTradability(ticker, symbol)
    : (existingSnapshot?.engineTruth.tradabilityClass ?? "INVALID");

  const isEligible =
    tradabilityClass === "TRADABLE" &&
    dataTruth.tickerHealth !== "NO_DATA" &&
    dataTruth.tickerHealth !== "FETCH_FAILED" &&
    lane !== "EXCLUDED";

  const engineTruth: SymbolEngineTruth = {
    releaseState: existingSnapshot?.engineTruth.releaseState ?? "IDLE",
    tier: existingSnapshot?.engineTruth.tier ?? "COLD",
    isEligible,
    ineligibilityReason: isEligible
      ? null
      : buildIneligibilityReason(
          tradabilityClass,
          dataTruth.tickerHealth,
          lane,
        ),
    tradabilityClass,
    exitabilityScore: computeExitabilityScore(ticker),
    lastStateTransition:
      existingSnapshot?.engineTruth.lastStateTransition ?? null,
    stateAge: existingSnapshot?.engineTruth.stateAge ?? null,
    pendingState: existingSnapshot?.engineTruth.pendingState ?? null,
    pendingStateCount: existingSnapshot?.engineTruth.pendingStateCount ?? 0,
    initialStateCommitted:
      existingSnapshot?.engineTruth.initialStateCommitted ?? false,
    // ── CANONICAL SEPARATION: preserve all processSymbol-populated engine truth fields.
    // buildCanonicalSnapshot() is called for lightweight Stage 2 ticker refreshes.
    // These fields are ONLY written by processSymbol — they must never be wiped by
    // a market refresh. Preserving them here ensures Stage 2 rebuilds do not destroy
    // the engine truth produced by Stage 3 processSymbol runs.
    blockerReason: existingSnapshot?.engineTruth.blockerReason ?? null,
    whyNowBreakdown: existingSnapshot?.engineTruth.whyNowBreakdown ?? null,
    holdBreakdown: existingSnapshot?.engineTruth.holdBreakdown ?? null,
    exitBreakdown: existingSnapshot?.engineTruth.exitBreakdown ?? null,
    stateTransitionHistory:
      existingSnapshot?.engineTruth.stateTransitionHistory ?? [],
  };

  // ── ScoringTruth (scaffold — uiak.ts will fill in) ─────────────────────────
  const scoringTruth: SymbolScoringTruth = existingSnapshot?.scoringTruth ?? {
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
      // All coefficients start as not_computed — engine pipeline will set
      // correct status ('computed' or 'not_applicable') when it first runs.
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
  };

  // ── PresentationTruth ─────────────────────────────────────────────────────
  const presentationTruth: SymbolPresentationTruth = buildPresentation(
    identity,
    engineTruth,
    dataTruth,
    market,
    klines15m,
  );

  // processSymbol has run if lastScoredAt is set on existing snapshot
  const processSymbolRan =
    (existingSnapshot?.scoringTruth.lastScoredAt ?? null) !== null;

  // ── Snapshot quality ──────────────────────────────────────────────────────
  const snapshotQuality = computeSnapshotQuality(
    dataTruth.tickerHealth,
    dataTruth.klines1mHealth,
    dataTruth.klines5mHealth,
    dataTruth.klines15mHealth,
    klines1m.length,
    engineTruth.releaseState,
    scoringTruth.uiak.total,
    identity.tfMode === "EARLY_LISTING",
    processSymbolRan,
  );

  // ── Generation IDs — read from store at build time ─────────────────────────
  const generationIds: GenerationIds =
    existingSnapshot?.generationIds ??
    useEngineStore.getState().getCurrentGenerationIds();

  return {
    identity,
    market,
    dataTruth,
    engineTruth,
    scoringTruth,
    presentationTruth,
    computedAt: now,
    snapshotQuality,
    generationIds,
    isEarlyListing: identity.tfMode === "EARLY_LISTING",
    isRevalidating: false,
    frozenCanonical: false,
  };
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function buildMarket(
  ticker: BinanceTicker24h | undefined,
  existing: CanonicalSymbolSnapshot | undefined,
): SymbolMarket {
  if (!ticker) {
    return (
      existing?.market ?? {
        price: 0,
        priceChangePercent24h: 0,
        volume24hUSDT: 0,
        quoteVolume24h: 0,
        openInterest: null,
        fundingRate: null,
        bidAskSpread: null,
        lastTradeTime: null,
      }
    );
  }
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  const mid =
    bid > 0 && ask > 0 ? (bid + ask) / 2 : Number.parseFloat(ticker.lastPrice);
  const spread =
    bid > 0 && ask > 0 && mid > 0 ? ((ask - bid) / mid) * 100 : null;

  return {
    price: Number.parseFloat(ticker.lastPrice),
    priceChangePercent24h: Number.parseFloat(ticker.priceChangePercent),
    volume24hUSDT: Number.parseFloat(ticker.volume),
    quoteVolume24h: Number.parseFloat(ticker.quoteVolume),
    openInterest: null,
    fundingRate: null,
    bidAskSpread: spread,
    lastTradeTime: ticker.closeTime,
  };
}

function worstHealth(classes: DataHealthClass[]): DataHealthClass {
  const order: DataHealthClass[] = [
    "NO_DATA",
    "FETCH_FAILED",
    "DATA_STALE",
    "PARTIAL",
    "DATA_READY",
  ];
  let worst: DataHealthClass = "DATA_READY";
  for (const c of classes) {
    if (order.indexOf(c) < order.indexOf(worst)) worst = c;
  }
  return worst;
}

function buildIneligibilityReason(
  tradability: string,
  tickerHealth: DataHealthClass,
  lane: string,
): string {
  if (lane === "EXCLUDED") return "Symbol excluded from universe";
  if (tickerHealth === "NO_DATA") return "No market data";
  if (tickerHealth === "FETCH_FAILED") return "Data fetch failed";
  if (tradability === "ILLIQUID") return "Insufficient liquidity";
  if (tradability === "INVALID")
    return "Symbol filtered (stablecoin/wrapped/dust)";
  if (tradability === "THIN") return "Volume too thin";
  return "Not eligible";
}

function computeExitabilityScore(ticker: BinanceTicker24h | undefined): number {
  if (!ticker) return 0;
  const qv = Number.parseFloat(ticker.quoteVolume);
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  const mid =
    bid > 0 && ask > 0 ? (bid + ask) / 2 : Number.parseFloat(ticker.lastPrice);
  const spread = bid > 0 && ask > 0 && mid > 0 ? ((ask - bid) / mid) * 100 : 10;

  // Volume score (0-60)
  const volScore = Math.min(60, (qv / 10_000_000) * 60);
  // Spread score (0-40) — lower spread = higher score
  const spreadScore = Math.max(0, 40 - spread * 20);
  return Math.min(100, Math.round(volScore + spreadScore));
}

function buildPresentation(
  identity: SymbolIdentity,
  engine: SymbolEngineTruth,
  data: SymbolDataTruth,
  _market: SymbolMarket,
  klines15m: BinanceKline[],
): SymbolPresentationTruth {
  const state = engine.releaseState;
  const health = data.tickerHealth;

  let healthDot: SymbolPresentationTruth["healthDotColor"] = "gray";
  if (health === "DATA_READY") healthDot = "green";
  else if (health === "PARTIAL") healthDot = "yellow";
  else if (health === "DATA_STALE" || health === "FETCH_FAILED")
    healthDot = "red";

  let primaryBadge: string | null = null;
  if (state === "ENTRY_NOW") primaryBadge = "ENTRY NOW";
  else if (state === "IGNITION") primaryBadge = "IGNITION";
  else if (state === "SECONDARY_IGNITION") primaryBadge = "2ND IGNITION";
  else if (state === "EXPANSION_ACTIVE") primaryBadge = "EXPANDING";
  else if (state === "PARABOLIC") primaryBadge = "PARABOLIC";
  else if (state === "BLOW_OFF_RISK") primaryBadge = "BLOW-OFF";
  else if (state === "EXHAUST_RISK") primaryBadge = "EXHAUSTING";
  else if (state === "EXIT_PRESSURE") primaryBadge = "EXIT PRESSURE";
  else if (state === "EXIT_NOW") primaryBadge = "EXIT NOW";
  else if (state === "INVALIDATED") primaryBadge = "INVALIDATED";
  else if (state === "CONTINUATION_BUILD") primaryBadge = "CONTINUATION";

  let secondaryBadge: string | null = null;
  if (identity.lane === "MACRO_CORE") secondaryBadge = "MACRO";
  if (identity.isNew) secondaryBadge = "NEW";

  let reliabilityWarning: string | null = null;
  if (data.isStale) reliabilityWarning = "Data stale";
  if (identity.tfMode === "EARLY_LISTING")
    reliabilityWarning = "Early listing — limited history";

  // Sparkline from last N closes in 15m klines
  const sparkline = klines15m
    .slice(-SPARKLINE_LENGTH)
    .map((k) => Number.parseFloat(k.close))
    .filter(Number.isFinite);

  return {
    displayLabel: identity.symbol.replace("USDT", ""),
    healthDotColor: healthDot,
    primaryBadge,
    secondaryBadge,
    tfModeLabel: identity.tfMode === "MATURE" ? "15m/5m/1m" : "5m/1m",
    reliabilityWarning,
    sparklineData: sparkline,
  };
}

// ─── PATCH HELPERS ────────────────────────────────────────────────────────────
// Used after scoring pipeline to update fields without full rebuild.

// patchKlinesHealth — updates dataTruth.klines*Health based on actual klines arrays.
// MUST be called in processSymbol whenever real klines data is available.
// This is the canonical fix for the "klines health never updated" root cause:
// without this, computeSnapshotQuality() always reads stale NO_DATA health,
// keeping every snapshot at Q1/Q3 and triggering the overwrite guard unnecessarily.
export function patchKlinesHealth(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  fetchedAt: number,
): CanonicalSymbolSnapshot {
  const healthFromArray = (
    arr: BinanceKline[],
    minGood: number,
  ): DataHealthClass => {
    if (arr.length === 0) return "NO_DATA";
    if (arr.length < minGood) return "PARTIAL";
    return "DATA_READY";
  };

  const k15Health = healthFromArray(klines15m, 20);
  const k5Health = healthFromArray(klines5m, 20);
  const k1Health = healthFromArray(klines1m, 10);

  return {
    ...snapshot,
    dataTruth: {
      ...snapshot.dataTruth,
      klines15mHealth:
        k15Health !== "NO_DATA"
          ? k15Health
          : snapshot.dataTruth.klines15mHealth,
      klines5mHealth:
        k5Health !== "NO_DATA" ? k5Health : snapshot.dataTruth.klines5mHealth,
      klines1mHealth:
        k1Health !== "NO_DATA" ? k1Health : snapshot.dataTruth.klines1mHealth,
      lastFetchedAt: fetchedAt,
    },
    computedAt: Date.now(),
  };
}

export function patchScoringTruth(
  snapshot: CanonicalSymbolSnapshot,
  patch: Partial<CanonicalSymbolSnapshot["scoringTruth"]>,
): CanonicalSymbolSnapshot {
  return {
    ...snapshot,
    scoringTruth: { ...snapshot.scoringTruth, ...patch },
    computedAt: Date.now(),
  };
}

export function patchEngineTruth(
  snapshot: CanonicalSymbolSnapshot,
  patch: Partial<CanonicalSymbolSnapshot["engineTruth"]>,
): CanonicalSymbolSnapshot {
  return {
    ...snapshot,
    engineTruth: { ...snapshot.engineTruth, ...patch },
    computedAt: Date.now(),
  };
}
