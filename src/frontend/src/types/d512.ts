// ─── D512 TYPE SYSTEM ───────────────────────────────────────────────────────

export type SymbolLane = "MACRO_CORE" | "RELEASE_UNIVERSE" | "EXCLUDED";

export type TradabilityClass =
  | "TRADABLE"
  | "THIN"
  | "ILLIQUID"
  | "INVALID"
  | "STABLECOIN"
  | "WRAPPED";

export type TFMode = "MATURE" | "EARLY_LISTING";

export type DataHealthClass =
  | "DATA_READY"
  | "DATA_STALE"
  | "FETCH_FAILED"
  | "NO_DATA"
  | "PARTIAL";

export type ReleaseState =
  | "IDLE"
  | "BUILDING"
  | "COMPRESSING"
  | "ACCUMULATING"
  | "LOADED"
  | "ARMED"
  | "ENTRY_NOW"
  | "IGNITION"
  | "EXPANSION_ACTIVE"
  | "CONTINUATION_BUILD"
  | "SECONDARY_IGNITION"
  | "PARABOLIC"
  | "BLOW_OFF_RISK"
  | "EXHAUST_RISK"
  | "EXIT_PRESSURE"
  | "EXIT_NOW"
  | "INVALIDATED";

// ─── MACRO STATE ─────────────────────────────────────────────────────────────
// Separate state type for MACRO_CORE lane symbols.
// MACRO_CORE symbols never go through the 17-state Release machine.

export type MacroState =
  | "REGIME_UNCLEAR" // insufficient data to classify
  | "RANGING" // sideways, no clear trend
  | "COMPRESSING" // range tightening — potential energy building
  | "BUILDING_PRESSURE" // momentum building, not yet permitting
  | "PERMITTING" // macro is actively permitting release candidates
  | "STRONG_TREND" // strong directional trend established
  | "EXHAUSTING"; // trend likely exhausting, reduced permission

export interface MacroCoefficients {
  macroPermission: number; // 0-100: how permissive macro env is for releases
  regimeStrength: number; // 0-100: strength/clarity of current regime
  releaseBias: number; // 0-100: bias toward releases vs ranging
  compressionBias: number; // 0-100: degree of compression (potential energy)
  macroState: MacroState; // macro-specific resolved state
}

export type TierClass = "CRITICAL" | "HOT" | "WARM" | "COLD";

// ─── SNAPSHOT QUALITY LEVEL ───────────────────────────────────────────────────
// Monotonic quality ranking — a weaker snapshot may NEVER overwrite a stronger one.

export enum SnapshotQualityLevel {
  Q0 = "Q0_NO_DATA", // no data at all
  Q1 = "Q1_TICKER_ONLY", // ticker valid but all klines absent/failed
  Q2 = "Q2_TICKER_PARTIAL_1M", // ticker + 1m partial (<20 candles), 5m/15m absent
  Q3 = "Q3_1M_5M_PARTIAL", // ticker + 1m valid + 5m partial, 15m absent
  Q4 = "Q4_1M_5M_15M_VALID", // all TF data valid, engine state still at IDLE default
  Q5 = "Q5_FULL_CANONICAL", // all data valid + entry engine resolved non-IDLE state OR strong UIAK
}

// Numeric rank for comparison (higher = stronger)
export const SNAPSHOT_QUALITY_RANK: Record<SnapshotQualityLevel, number> = {
  [SnapshotQualityLevel.Q0]: 0,
  [SnapshotQualityLevel.Q1]: 1,
  [SnapshotQualityLevel.Q2]: 2,
  [SnapshotQualityLevel.Q3]: 3,
  [SnapshotQualityLevel.Q4]: 4,
  [SnapshotQualityLevel.Q5]: 5,
};

// ─── GENERATION IDS ───────────────────────────────────────────────────────────
// Every snapshot must carry generation IDs so the board can reject mixed-generation renders.

export interface GenerationIds {
  universeGeneration: number; // incremented each time exchangeInfo refreshes
  marketGeneration: number; // incremented each ticker fetch cycle
  canonicalGeneration: number; // incremented each full canonical recompute cycle
  rankingGeneration: number; // incremented each time top5 changes
}

// ─── SUB-OBJECTS ─────────────────────────────────────────────────────────────

export interface SymbolIdentity {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  lane: SymbolLane;
  tfMode: TFMode;
  isNew: boolean; // listed < 30d
}

export interface SymbolMarket {
  price: number;
  priceChangePercent24h: number;
  volume24hUSDT: number;
  quoteVolume24h: number;
  openInterest: number | null;
  fundingRate: number | null;
  bidAskSpread: number | null;
  lastTradeTime: number | null;
}

export interface SymbolDataTruth {
  tickerHealth: DataHealthClass;
  klines15mHealth: DataHealthClass;
  klines5mHealth: DataHealthClass;
  klines1mHealth: DataHealthClass;
  lastFetchedAt: number | null;
  isStale: boolean;
  staleSince: number | null;
}

// ─── STATE TRANSITION RECORD ─────────────────────────────────────────────────
// Per-symbol record of canonical state changes with context at time of transition.
// Kept as last 20 entries in SymbolEngineTruth.stateTransitionHistory.

export interface StateTransitionRecord {
  timestamp: string; // ISO UTC
  fromState: string;
  toState: string;
  entryCoefficient: number;
  triggerReason: string;
}

export interface SymbolEngineTruth {
  releaseState: ReleaseState;
  tier: TierClass;
  isEligible: boolean;
  ineligibilityReason: string | null;
  // ── Blocker / gating reason ───────────────────────────────────────────────
  // Output of computeBlocker(). Explains WHY the canonical state has not advanced.
  // MUST be set for all IDLE symbols — null is only valid for non-IDLE active states.
  // Never hide this in the UI when set.
  blockerReason?: string | null;
  tradabilityClass: TradabilityClass;
  exitabilityScore: number; // 0-100
  lastStateTransition: number | null;
  stateAge: number | null; // ms in current state
  // ── Hysteresis fields — prevent borderline threshold flipping ───────────────
  // A state transition is committed only after the new state is confirmed for
  // HYSTERESIS_THRESHOLD consecutive cycles. Until then, currentState is kept
  // and pendingState tracks the candidate transition.
  pendingState: ReleaseState | null; // candidate next state awaiting confirmation
  pendingStateCount: number; // consecutive cycles pendingState has been resolved
  // ── Initial state committed flag ─────────────────────────────────────────────
  // Set to true only after the FIRST confirmed hysteresis transition since engine
  // start. When false, "state since" timestamps should show "initial" not a raw
  // elapsed time — the state was never confirmed via hysteresis.
  initialStateCommitted: boolean;
  // ── State transition history (RELEASE_UNIVERSE only) ─────────────────────────
  // Populated by processReleaseSymbol on every hysteresis-confirmed state transition.
  // Keeps last 20 records. null/empty before first confirmed transition.
  stateTransitionHistory?: StateTransitionRecord[];
  // ── Why-Now breakdown (RELEASE_UNIVERSE only) ────────────────────────────────
  // Populated by processReleaseSymbol after computeEntryCoefficient runs.
  // null for MACRO_CORE symbols — they use MacroCoefficients instead.
  whyNowBreakdown?: WhyNowBreakdown | null;
  // ── Hold breakdown (RELEASE_UNIVERSE only, post-entry states) ────────────────
  // Populated by processReleaseSymbol after computeHoldFull runs.
  // null until state reaches IGNITION or beyond.
  holdBreakdown?: HoldBreakdown | null;
  // ── Exit breakdown (RELEASE_UNIVERSE only, post-expansion states) ─────────────
  // Populated by processReleaseSymbol after computeExitCoefficient runs.
  // null until state reaches EXPANSION_ACTIVE or beyond.
  exitBreakdown?: ExitBreakdown | null;
}

export interface UIAKScores {
  tradability: number; // 0-20
  asymmetry: number; // 0-20
  accumulation: number; // 0-15
  compression: number; // 0-15
  triggerProximity: number; // 0-15
  moveWorth: number; // 0-10
  dataValidity: number; // 0-5
  total: number; // 0-100
  penalty: number; // negative modifier
  band: "STRONG" | "MODERATE" | "WEAK" | "DISQUALIFIED";
}

// ─── COEFFICIENT COMPUTED STATUS ─────────────────────────────────────────────
// Explicit three-state status for each coefficient.
// Zero (0) is NOT a valid "not computed" signal — use this type instead.
//
//   'computed'       = value was actually derived from real market data
//   'not_computed'   = coefficient should be computed but gate condition not yet met
//                      (e.g., Hold requires postEntry state — gate not cleared)
//   'not_applicable' = coefficient is semantically irrelevant for this symbol/lane
//                      (e.g., Release coefficients for MACRO_CORE symbols)

export type CoefficientComputedStatus =
  | "computed"
  | "not_computed"
  | "not_applicable";

export interface CoefficientSet {
  entry: number; // 0-100
  hold: number; // 0-100
  continuation: number; // 0-100
  exit: number; // 0-100
  blowOffRisk: number; // 0-100
  // Per-coefficient status — REQUIRED. Never use 0 as a "not computed" signal.
  entryStatus: CoefficientComputedStatus;
  holdStatus: CoefficientComputedStatus;
  continuationStatus: CoefficientComputedStatus;
  exitStatus: CoefficientComputedStatus;
  blowOffRiskStatus: CoefficientComputedStatus;
}

export interface SymbolScoringTruth {
  uiak: UIAKScores;
  coefficients: CoefficientSet;
  rankPosition: number | null; // position in top5, null if not ranked
  promotionScore: number; // lightweight score used for candidate selection ONLY — never written to uiak
  invalidationTriggers: string[];
  continuationShelf: boolean; // secondary ignition candidate
  exhaustionCluster: boolean; // near-exhaustion
  lastScoredAt: number | null;
}

export interface SymbolPresentationTruth {
  displayLabel: string;
  healthDotColor: "green" | "yellow" | "red" | "gray";
  primaryBadge: string | null;
  secondaryBadge: string | null;
  tfModeLabel: string;
  reliabilityWarning: string | null;
  sparklineData: number[]; // last N close prices for mini chart
}

// ─── EXIT BREAKDOWN ──────────────────────────────────────────────────────────
// Per-component decomposition of the Exit Coefficient.
// Populated only for RELEASE_UNIVERSE symbols in post-expansion states
// (EXPANSION_ACTIVE, CONTINUATION_BUILD, SECONDARY_IGNITION, PARABOLIC,
//  BLOW_OFF_RISK, EXHAUST_RISK, EXIT_PRESSURE, EXIT_NOW).
// null before EXPANSION_ACTIVE — gate condition not yet met.

export interface ExitComponentScore {
  name: string; // e.g. "Bearish Divergence Risk"
  score: number; // 0–100
  weight: number; // contribution weight
  weightedScore: number; // contribution points
  reason: string; // brief reason
  status: "computed" | "not_computed" | "not_applicable";
  isSignaling: boolean; // true if score >= 50 (counts toward cluster)
}

export interface ExitBreakdown {
  components: ExitComponentScore[];
  exitCoefficient: number; // cluster-adjusted score
  rawScore: number; // weighted avg before cluster adjustment
  activeClusterCount: number; // number of components with score >= 50
  exhaustionClusterTruth: string; // e.g. "3 of 7 components signaling exit pressure"
  exitPressureExplanation: string; // top 2 reasons driving the score
}

// ─── HOLD BREAKDOWN ──────────────────────────────────────────────────────────
// Per-component decomposition of the Hold Coefficient.
// Populated only for RELEASE_UNIVERSE symbols in post-entry states (IGNITION+).
// null when Hold gate has not been cleared.

export interface HoldComponentScore {
  name: string; // e.g. "Expansion Health"
  score: number; // 0–100
  weight: number; // contribution weight
  weightedScore: number; // contribution points
  reason: string; // brief reason
  status: "computed" | "not_computed" | "not_applicable";
}

export interface HoldBreakdown {
  components: HoldComponentScore[];
  holdCoefficient: number;
  viabilityLabel: "STRONG" | "MODERATE" | "WEAK" | "BREAKING_DOWN";
  shelfNote: string; // brief re-accumulation / shelf quality note
}

// ─── WHY-NOW BREAKDOWN ───────────────────────────────────────────────────────
// Per-component decomposition of the Entry Coefficient.
// Populated only for RELEASE_UNIVERSE symbols after processSymbol runs.
// null for MACRO_CORE symbols — they use MacroCoefficients instead.

export interface EntryComponentScore {
  name: string; // e.g. "Context 15m"
  score: number; // 0–100
  weight: number; // contribution weight (e.g. 0.15)
  weightedScore: number; // score * weight * 100 (contribution points)
  reason: string; // brief reason string
  status: "computed" | "not_computed" | "not_applicable";
}

export interface WhyNowBreakdown {
  components: EntryComponentScore[];
  entryCoefficient: number; // weighted aggregate
  dominantSignal: string; // name of highest-weighted contributing component
  weakestLink: string; // name of lowest-scored component (among computed ones)
}

// ─── CANONICAL SYMBOL SNAPSHOT ───────────────────────────────────────────────

export interface CanonicalSymbolSnapshot {
  identity: SymbolIdentity;
  market: SymbolMarket;
  dataTruth: SymbolDataTruth;
  engineTruth: SymbolEngineTruth;
  scoringTruth: SymbolScoringTruth;
  presentationTruth: SymbolPresentationTruth;
  computedAt: number;

  // ── Macro regime coefficients — only populated for MACRO_CORE lane symbols ─
  // Release coefficients (engineTruth.releaseState / scoringTruth.coefficients)
  // must NOT be used to read macro context.
  macroCoefficients?: MacroCoefficients;

  // ── Early listing flag — true for symbols without 15m klines history ────────
  // When true, Q5 may be reached with only 1m + 5m data (no 15m required).
  isEarlyListing?: boolean;

  // ── Snapshot integrity fields (required for monotonic overwrite guard) ──────
  snapshotQuality: SnapshotQualityLevel;
  generationIds: GenerationIds;
  isRevalidating: boolean; // true = waiting for deeper recompute; do NOT downgrade state
  frozenCanonical: boolean; // true = freeze-last-good rule is active
}

// ─── TIER RUNTIME ────────────────────────────────────────────────────────────

export interface TierRuntimeEntry {
  tier: TierClass;
  symbols: string[];
  count: number;
  klinesFetched: boolean;
  lastCycleMs: number | null;
}

// ─── DIAGNOSTICS ─────────────────────────────────────────────────────────────

export interface FetchHealth {
  endpoint: "exchangeInfo" | "ticker24h" | "klines";
  lastAttempt: number | null;
  lastSuccess: number | null;
  lastError: string | null;
  successCount: number;
  failCount: number;
  consecutiveFails: number;
  latencyMs: number | null;
}

export interface EngineEvent {
  id: string;
  ts: number;
  type:
    | "STATE_TRANSITION"
    | "TIER_CHANGE"
    | "PROMOTION"
    | "DEMOTION"
    | "INVALIDATION"
    | "FETCH_FAIL"
    | "FETCH_RECOVERY"
    | "RANKING_SHIFT"
    | "IGNITION"
    | "EXHAUSTION"
    | "OVERWRITE_GUARD";
  symbol: string | null;
  detail: string;
}

export interface HotPathTrace {
  ts: number;
  phase: "STAGE1" | "STAGE2" | "STAGE3" | "SCORE" | "RANK" | "STABILIZE";
  durationMs: number;
  symbolsProcessed: number;
  detail: string;
}

// ─── TOP 5 INVALIDATION RECORD ───────────────────────────────────────────────
// Recorded whenever a symbol exits the Top 5 (was in Top 5 last cycle, not this cycle).

export interface Top5InvalidationRecord {
  symbol: string;
  timestamp: string; // ISO UTC
  reason: string; // e.g. "ExitCoefficient 78 — EXIT_NOW state" or "UIAK dropped below threshold"
  uiakAtExit: number;
  stateAtExit: string;
}

export interface EligibilityTruth {
  totalDiscovered: number;
  tradable: number;
  promoted: number;
  deepAnalysis: number;
  excluded: number;
  macroCore: number;
  stablecoin: number;
  wrapped: number;
  thin: number;
  invalid: number;
  // Pipeline stage audit counts (added for diagnostics visibility)
  q5Count: number; // symbols with Q5 canonical snapshot
  passingThreshold: number; // symbols passing active UIAK threshold
  adaptiveMode: boolean; // true = adaptive threshold is active
  adaptiveThreshold: number; // effective UIAK threshold (strict or adaptive)
  entryBufferCount: number; // symbols in stabilization entry buffer
  // Deep-analysis queue truth — added for pipeline debugging
  queuedAwaitingKlines: number; // promoted symbols that had no klines yet (processed with partial data)
  currentlyProcessing: number; // symbols that entered processSymbol this cycle
  rejectedBeforeDeepAnalysis: number; // symbols in universe but not promoted (score < 35)
  rejectedAfterDeepAnalysis: number; // promoted, ran state machine, but computeBlocker() non-null
  canonicalSnapshotRejectionReasons: string[]; // top reasons Q5 was not reached
  adaptiveBlockedReason: string | null; // why adaptive mode is blocked (null = not blocked)
  // ── 6 required pipeline truth counters ──────────────────────────────────────
  promotedPendingDeepAnalysis: number; // promoted symbols bootstrapped to WARM but still awaiting klines
  promotedRejectedBeforeDeepAnalysis: number; // RELEASE_UNIVERSE symbols with promotionScore < threshold AND tier=COLD
  deepAnalysisQueueSize: number; // count of symbols in promotedSymbols Set before Step 4
  deepAnalysisRunningCount: number; // count of processSymbol calls this cycle (= currentlyProcessing)
  canonicalSnapshotSuccessCount: number; // cumulative Q5 builds ever (persists across cycles)
  canonicalSnapshotRejectionReasonMap: Record<string, number>; // reason → count map
  // ── processSymbol granular counters ─────────────────────────────────────────
  processSymbolCompleted: number; // count of processSymbol calls that returned without exception
  canonicalSnapshotRejected: number; // processSymbolCompleted - canonicalSnapshotBuilt (Q5 not reached)
  // ── Per-cycle counters (reset each Stage 3 execution) ────────────────────────
  cycleProcessSymbolStarted: number; // this cycle: symbols entered processSymbol
  cycleProcessSymbolCompleted: number; // this cycle: processSymbol returned without exception
  cycleCanonicalBuilt: number; // this cycle: Q5 snapshots built
  cycleRejected: number; // this cycle: promoted symbols rejected (after process)
  lastCycleTimestamp: string; // ISO UTC when last Stage 3 ran
}

export interface FreshnessTruth {
  symbolsWithFreshTicker: number;
  symbolsWithStaleTicker: number;
  symbolsWithNoTicker: number;
  symbolsWithFreshKlines: number;
  symbolsWithStaleKlines: number;
  symbolsWithNoKlines: number;
  oldestTickerAge: number | null;
  oldestKlineAge: number | null;
}

export interface RankingTruth {
  cycleCount: number;
  lastStabilizationAt: number | null;
  stabilizationWindowMs: number;
  top5: Array<{ symbol: string; uiak: number; state: ReleaseState }>;
  candidates: string[];
  droppedThisCycle: string[];
  addedThisCycle: string[];
}

export interface DiagnosticsState {
  hotPathTrace: HotPathTrace[];
  tierRuntime: TierRuntimeEntry[];
  eligibility: EligibilityTruth;
  freshness: FreshnessTruth;
  events: EngineEvent[];
  rankingTruth: RankingTruth;
  fetchHealth: FetchHealth[];
  errorLog: Array<{ ts: number; source: string; message: string }>;
  // ── Top 5 invalidation log (keep last 20) ────────────────────────────────────
  top5InvalidationLog: Top5InvalidationRecord[];
}

// ─── INIT STATE MACHINE ───────────────────────────────────────────────────────

export type InitStageStatus =
  | "pending"
  | "in_progress"
  | "success"
  | "failed"
  | "skipped";

export interface InitStageRecord {
  stageNum: 1 | 2 | 3 | 4 | 5;
  label: string;
  status: InitStageStatus;
  startedAt: number | null; // unix ms
  completedAt: number | null; // unix ms
  elapsedMs: number | null; // completedAt - startedAt
  blockingReason: string | null; // set on failure / stall
}

export interface InitState {
  stages: InitStageRecord[]; // exactly 5, indexed 0-4
  overallStatus: "idle" | "running" | "complete" | "failed" | "degraded";
  failedAt: number | null;
  errorSummary: string | null;
}

// ─── POLLING STATUS ───────────────────────────────────────────────────────────

export type PollingStage =
  | "IDLE"
  | "STAGE1"
  | "STAGE2"
  | "STAGE3"
  | "SCORING"
  | "ERROR";

export interface PollingStatus {
  stage: PollingStage;
  isRunning: boolean;
  nextRefreshIn: number | null; // seconds
  lastFullCycleAt: number | null;
  cycleCount: number;
  errorMessage: string | null;
}

// ─── BACKEND RESPONSE ENVELOPE ───────────────────────────────────────────────

export interface BackendEnvelope<T> {
  status: "ok" | "error";
  data: T | null;
  fetchedAt?: number;
  stale: boolean | null;
  error?: string | null;
  message?: string | null;
  ageMs?: number;
}

// ─── BINANCE RAW TYPES ────────────────────────────────────────────────────────

export interface BinanceExchangeSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  contractType: string;
  onboardDate: number;
}

export interface BinanceTicker24h {
  symbol: string;
  priceChangePercent: string;
  lastPrice: string;
  volume: string;
  quoteVolume: string;
  bidPrice: string;
  askPrice: string;
  openTime: number;
  closeTime: number;
  highPrice: string;
  lowPrice: string;
}

export interface BinanceKline {
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
  quoteVolume: string;
  trades: number;
}
