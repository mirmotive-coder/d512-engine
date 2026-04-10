// ─── D512 ENGINE STORE (Zustand) ─────────────────────────────────────────────
// Single source of truth for all engine state.
// Implements monotonic overwrite guard: weaker snapshots cannot overwrite stronger ones.

import { create } from "zustand";
import {
  MACRO_SYMBOLS,
  MAX_ENGINE_EVENTS,
  MAX_ERROR_LOG,
  MAX_HOT_PATH_TRACES,
  TOP5_COUNT,
} from "../lib/constants";
import type {
  CanonicalSymbolSnapshot,
  DiagnosticsState,
  EngineEvent,
  FetchHealth,
  HotPathTrace,
  InitStageRecord,
  InitStageStatus,
  InitState,
  PollingStatus,
  ReleaseState,
  TierClass,
  TierRuntimeEntry,
  Top5InvalidationRecord,
} from "../types/d512";
import { SNAPSHOT_QUALITY_RANK, SnapshotQualityLevel } from "../types/d512";

// ─── STALE THRESHOLD FOR OVERWRITE GUARD ─────────────────────────────────────
// A snapshot older than this may be overwritten by a weaker snapshot.
const OVERWRITE_GUARD_STALE_MS = 90_000; // 90 seconds

// ─── STATE SHAPE ─────────────────────────────────────────────────────────────

interface EngineState {
  // Universe
  symbols: Map<string, CanonicalSymbolSnapshot>;
  top5: string[]; // symbol keys, ranked
  pressureCandidates: string[]; // symbols in LOADED / ARMED / ENTRY_NOW
  macroCore: string[]; // BTC/ETH/BNB/SOL snapshots
  tierAssignments: Map<string, TierClass>;
  selectedSymbol: string | null;

  // Generation counters
  universeGeneration: number;
  marketGeneration: number;
  canonicalGeneration: number;
  rankingGeneration: number;

  // Persistent cumulative counter: total Q5 snapshots ever built across all cycles.
  // This is the ground truth for whether the canonical pipeline has EVER worked.
  canonicalSnapshotSuccessCount: number;

  // Diagnostics
  diagnostics: DiagnosticsState;

  // Polling
  pollingStatus: PollingStatus;

  // Init flag
  isInitialized: boolean;

  // Init state machine
  initState: InitState;
}

// ─── ACTIONS SHAPE ───────────────────────────────────────────────────────────

interface EngineActions {
  // Bulk snapshot update (after Stage2 scoring)
  setSymbols: (symbols: Map<string, CanonicalSymbolSnapshot>) => void;
  upsertSymbol: (snapshot: CanonicalSymbolSnapshot) => void;

  // Rank management
  setTop5: (symbols: string[]) => void;
  setPressureCandidates: (symbols: string[]) => void;

  // Tier management
  setTierAssignment: (symbol: string, tier: TierClass) => void;
  setTierAssignments: (assignments: Map<string, TierClass>) => void;

  // Symbol selection
  setSelectedSymbol: (symbol: string | null) => void;

  // Generation counters
  bumpUniverseGeneration: () => void;
  bumpMarketGeneration: () => void;
  bumpCanonicalGeneration: () => void;
  bumpRankingGeneration: () => void;
  getCurrentGenerationIds: () => {
    universeGeneration: number;
    marketGeneration: number;
    canonicalGeneration: number;
    rankingGeneration: number;
  };

  // Cumulative Q5 success counter — never resets, survives across cycles
  incrementCanonicalSnapshotSuccess: (count: number) => void;
  getCanonicalSnapshotSuccessCount: () => number;

  // Diagnostics
  appendHotPathTrace: (trace: HotPathTrace) => void;
  setTierRuntime: (entries: TierRuntimeEntry[]) => void;
  updateFetchHealth: (health: FetchHealth) => void;
  appendEvent: (event: EngineEvent) => void;
  appendError: (source: string, message: string) => void;
  updateEligibilityTruth: (
    counts: Partial<DiagnosticsState["eligibility"]>,
  ) => void;
  updateFreshnessTruth: (truth: Partial<DiagnosticsState["freshness"]>) => void;
  updateRankingTruth: (
    truth: Partial<DiagnosticsState["rankingTruth"]>,
  ) => void;

  // Top 5 invalidation log
  appendTop5Invalidation: (record: Top5InvalidationRecord) => void;

  // Polling
  setPollingStatus: (status: Partial<PollingStatus>) => void;

  // Init
  setInitialized: (v: boolean) => void;

  // Init state machine
  setInitStage: (
    stageNum: 1 | 2 | 3 | 4 | 5,
    status: InitStageStatus,
    blockingReason?: string | null,
  ) => void;
  setInitOverallStatus: (
    status: InitState["overallStatus"],
    errorSummary?: string | null,
  ) => void;
  resetInitState: () => void;
}

// ─── INITIAL INIT STATE ──────────────────────────────────────────────────────

const INIT_STAGE_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "ExchangeInfo — Discover active USDT perpetuals",
  2: "Universe resolve — Classify & build symbol snapshots",
  3: "Initial market snapshot — 24hr ticker batch",
  4: "Canonical snapshot build — Klines + coefficients",
  5: "Ranking ready — UIAK scoring & Top 5 stabilization",
};

function makeInitState(): InitState {
  const stages: InitStageRecord[] = (
    [1, 2, 3, 4, 5] as Array<1 | 2 | 3 | 4 | 5>
  ).map((n) => ({
    stageNum: n,
    label: INIT_STAGE_LABELS[n],
    status: "pending" as InitStageStatus,
    startedAt: null,
    completedAt: null,
    elapsedMs: null,
    blockingReason: null,
  }));
  return {
    stages,
    overallStatus: "idle",
    failedAt: null,
    errorSummary: null,
  };
}

// ─── INITIAL DIAGNOSTICS ─────────────────────────────────────────────────────

function makeDiagnostics(): DiagnosticsState {
  return {
    hotPathTrace: [],
    tierRuntime: [],
    eligibility: {
      totalDiscovered: 0,
      tradable: 0,
      promoted: 0,
      deepAnalysis: 0,
      excluded: 0,
      macroCore: MACRO_SYMBOLS.length,
      stablecoin: 0,
      wrapped: 0,
      thin: 0,
      invalid: 0,
      q5Count: 0,
      passingThreshold: 0,
      adaptiveMode: false,
      adaptiveThreshold: 45,
      entryBufferCount: 0,
      queuedAwaitingKlines: 0,
      currentlyProcessing: 0,
      rejectedBeforeDeepAnalysis: 0,
      rejectedAfterDeepAnalysis: 0,
      canonicalSnapshotRejectionReasons: [],
      adaptiveBlockedReason: null,
      // 6 new required pipeline truth counters
      promotedPendingDeepAnalysis: 0,
      promotedRejectedBeforeDeepAnalysis: 0,
      deepAnalysisQueueSize: 0,
      deepAnalysisRunningCount: 0,
      canonicalSnapshotSuccessCount: 0,
      canonicalSnapshotRejectionReasonMap: {},
      // processSymbol granular counters
      processSymbolCompleted: 0,
      canonicalSnapshotRejected: 0,
      // Per-cycle counters
      cycleProcessSymbolStarted: 0,
      cycleProcessSymbolCompleted: 0,
      cycleCanonicalBuilt: 0,
      cycleRejected: 0,
      lastCycleTimestamp: "",
    },
    freshness: {
      symbolsWithFreshTicker: 0,
      symbolsWithStaleTicker: 0,
      symbolsWithNoTicker: 0,
      symbolsWithFreshKlines: 0,
      symbolsWithStaleKlines: 0,
      symbolsWithNoKlines: 0,
      oldestTickerAge: null,
      oldestKlineAge: null,
    },
    events: [],
    rankingTruth: {
      cycleCount: 0,
      lastStabilizationAt: null,
      stabilizationWindowMs: 30_000,
      top5: [],
      candidates: [],
      droppedThisCycle: [],
      addedThisCycle: [],
    },
    fetchHealth: [
      {
        endpoint: "exchangeInfo",
        lastAttempt: null,
        lastSuccess: null,
        lastError: null,
        successCount: 0,
        failCount: 0,
        consecutiveFails: 0,
        latencyMs: null,
      },
      {
        endpoint: "ticker24h",
        lastAttempt: null,
        lastSuccess: null,
        lastError: null,
        successCount: 0,
        failCount: 0,
        consecutiveFails: 0,
        latencyMs: null,
      },
      {
        endpoint: "klines",
        lastAttempt: null,
        lastSuccess: null,
        lastError: null,
        successCount: 0,
        failCount: 0,
        consecutiveFails: 0,
        latencyMs: null,
      },
    ],
    errorLog: [],
    top5InvalidationLog: [],
  };
}

// ─── MONOTONIC OVERWRITE GUARD ────────────────────────────────────────────────
// Returns the snapshot that should be stored.
// Rule: a weaker snapshot (lower Q) may NOT overwrite a stronger snapshot (higher Q)
//       unless the existing snapshot is stale (older than OVERWRITE_GUARD_STALE_MS).

function applyOverwriteGuard(
  incoming: CanonicalSymbolSnapshot,
  existing: CanonicalSymbolSnapshot | undefined,
): CanonicalSymbolSnapshot {
  if (!existing) return incoming;

  const incomingRank = SNAPSHOT_QUALITY_RANK[incoming.snapshotQuality];
  const existingRank = SNAPSHOT_QUALITY_RANK[existing.snapshotQuality];
  const existingAge = Date.now() - existing.computedAt;
  const existingIsStale = existingAge > OVERWRITE_GUARD_STALE_MS;

  // If incoming is same quality or stronger — full overwrite allowed
  if (incomingRank >= existingRank) {
    return { ...incoming, isRevalidating: false, frozenCanonical: false };
  }

  // Incoming is weaker. If existing is stale — allow overwrite (data degraded anyway)
  if (existingIsStale) {
    return { ...incoming, isRevalidating: false, frozenCanonical: false };
  }

  // GUARD: incoming is weaker AND existing is fresh — freeze last good canonical.
  // Only update market data and dataTruth freshness fields. Keep engine/scoring truth.
  const frozen: CanonicalSymbolSnapshot = {
    ...existing,
    // Update safe fields: market price/volume
    market: incoming.market,
    // Update dataTruth freshness but keep existing health indicators
    dataTruth: {
      ...existing.dataTruth,
      lastFetchedAt: incoming.dataTruth.lastFetchedAt,
      // If incoming reports something better on ticker, trust it
      tickerHealth:
        incoming.dataTruth.tickerHealth === "DATA_READY"
          ? incoming.dataTruth.tickerHealth
          : existing.dataTruth.tickerHealth,
    },
    // Preserve canonical engine/scoring truth from existing
    engineTruth: existing.engineTruth,
    scoringTruth: existing.scoringTruth,
    // Keep existing presentation but update sparkline if incoming has data
    presentationTruth: {
      ...existing.presentationTruth,
      sparklineData:
        incoming.presentationTruth.sparklineData.length > 0
          ? incoming.presentationTruth.sparklineData
          : existing.presentationTruth.sparklineData,
    },
    computedAt: Date.now(),
    // Update quality to reflect that we're holding a frozen state
    snapshotQuality: existing.snapshotQuality,
    generationIds: incoming.generationIds,
    isRevalidating: true,
    frozenCanonical: true,
  };

  return frozen;
}

// ─── STORE ───────────────────────────────────────────────────────────────────

export const useEngineStore = create<EngineState & EngineActions>()(
  (set, get) => ({
    symbols: new Map(),
    top5: [],
    pressureCandidates: [],
    macroCore: [...MACRO_SYMBOLS],
    tierAssignments: new Map(),
    selectedSymbol: null,

    // Generation counters start at 1
    universeGeneration: 1,
    marketGeneration: 1,
    canonicalGeneration: 1,
    rankingGeneration: 1,

    // Persistent cumulative Q5 success counter — never resets across cycles
    canonicalSnapshotSuccessCount: 0,

    diagnostics: makeDiagnostics(),
    pollingStatus: {
      stage: "IDLE",
      isRunning: false,
      nextRefreshIn: null,
      lastFullCycleAt: null,
      cycleCount: 0,
      errorMessage: null,
    },
    isInitialized: false,
    initState: makeInitState(),

    // ── Snapshot updates ──────────────────────────────────────────────────────

    setSymbols: (incoming) =>
      set((state) => {
        const next = new Map<string, CanonicalSymbolSnapshot>();
        for (const [sym, snap] of incoming) {
          const existing = state.symbols.get(sym);
          next.set(sym, applyOverwriteGuard(snap, existing));
        }
        // Preserve symbols present in existing store but absent from incoming
        // (avoids clobbering symbols not in this batch)
        for (const [sym, snap] of state.symbols) {
          if (!next.has(sym)) next.set(sym, snap);
        }
        return { symbols: next };
      }),

    upsertSymbol: (snapshot) =>
      set((state) => {
        const existing = state.symbols.get(snapshot.identity.symbol);
        const next = new Map(state.symbols);
        next.set(
          snapshot.identity.symbol,
          applyOverwriteGuard(snapshot, existing),
        );
        return { symbols: next };
      }),

    // ── Rank management ───────────────────────────────────────────────────────
    setTop5: (symbols) =>
      set((state) => {
        const newTop5 = symbols.slice(0, TOP5_COUNT);
        const changed = JSON.stringify(newTop5) !== JSON.stringify(state.top5);
        return {
          top5: newTop5,
          rankingGeneration: changed
            ? state.rankingGeneration + 1
            : state.rankingGeneration,
        };
      }),

    setPressureCandidates: (symbols) => set({ pressureCandidates: symbols }),

    // ── Tier management ───────────────────────────────────────────────────────
    setTierAssignment: (symbol, tier) =>
      set((state) => {
        const next = new Map(state.tierAssignments);
        next.set(symbol, tier);
        return { tierAssignments: next };
      }),

    setTierAssignments: (assignments) => set({ tierAssignments: assignments }),

    // ── Symbol selection ─────────────────────────────────────────────────────
    setSelectedSymbol: (symbol) => set({ selectedSymbol: symbol }),

    // ── Generation counters ───────────────────────────────────────────────────
    bumpUniverseGeneration: () =>
      set((state) => ({ universeGeneration: state.universeGeneration + 1 })),

    bumpMarketGeneration: () =>
      set((state) => ({ marketGeneration: state.marketGeneration + 1 })),

    bumpCanonicalGeneration: () =>
      set((state) => ({ canonicalGeneration: state.canonicalGeneration + 1 })),

    bumpRankingGeneration: () =>
      set((state) => ({ rankingGeneration: state.rankingGeneration + 1 })),

    getCurrentGenerationIds: () => {
      const s = get();
      return {
        universeGeneration: s.universeGeneration,
        marketGeneration: s.marketGeneration,
        canonicalGeneration: s.canonicalGeneration,
        rankingGeneration: s.rankingGeneration,
      };
    },

    // ── Cumulative Q5 success counter ─────────────────────────────────────────
    incrementCanonicalSnapshotSuccess: (count) =>
      set((state) => ({
        canonicalSnapshotSuccessCount:
          state.canonicalSnapshotSuccessCount + count,
      })),

    getCanonicalSnapshotSuccessCount: () => get().canonicalSnapshotSuccessCount,

    // ── Diagnostics ───────────────────────────────────────────────────────────
    appendHotPathTrace: (trace) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          hotPathTrace: [trace, ...state.diagnostics.hotPathTrace].slice(
            0,
            MAX_HOT_PATH_TRACES,
          ),
        },
      })),

    setTierRuntime: (entries) =>
      set((state) => ({
        diagnostics: { ...state.diagnostics, tierRuntime: entries },
      })),

    updateFetchHealth: (health) =>
      set((state) => {
        const updated = state.diagnostics.fetchHealth.map((h) =>
          h.endpoint === health.endpoint ? { ...h, ...health } : h,
        );
        return { diagnostics: { ...state.diagnostics, fetchHealth: updated } };
      }),

    appendEvent: (event) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          events: [event, ...state.diagnostics.events].slice(
            0,
            MAX_ENGINE_EVENTS,
          ),
        },
      })),

    appendError: (source, message) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          errorLog: [
            { ts: Date.now(), source, message },
            ...state.diagnostics.errorLog,
          ].slice(0, MAX_ERROR_LOG),
        },
      })),

    updateEligibilityTruth: (counts) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          eligibility: { ...state.diagnostics.eligibility, ...counts },
        },
      })),

    updateFreshnessTruth: (truth) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          freshness: { ...state.diagnostics.freshness, ...truth },
        },
      })),

    updateRankingTruth: (truth) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          rankingTruth: { ...state.diagnostics.rankingTruth, ...truth },
        },
      })),

    appendTop5Invalidation: (record) =>
      set((state) => ({
        diagnostics: {
          ...state.diagnostics,
          top5InvalidationLog: [
            record,
            ...state.diagnostics.top5InvalidationLog,
          ].slice(0, 20),
        },
      })),

    // ── Polling status ────────────────────────────────────────────────────────
    setPollingStatus: (status) =>
      set((state) => ({
        pollingStatus: { ...state.pollingStatus, ...status },
      })),

    // ── Init ─────────────────────────────────────────────────────────────────
    setInitialized: (v) => set({ isInitialized: v }),

    setInitStage: (stageNum, status, blockingReason = null) =>
      set((state) => {
        // ── STRICT DEPENDENCY GATING ──────────────────────────────────────────
        // stage N+1 CANNOT complete before stage N is 'success'.
        // Dependencies: { 2:[1], 3:[2], 4:[3], 5:[4] }
        // If a downstream stage attempts to complete while upstream is not yet
        // done, block it — set to 'pending' instead and log a warning.
        const isCompletionStatus = status === "success" || status === "skipped";

        if (isCompletionStatus && stageNum > 1) {
          const upstreamNum = (stageNum - 1) as 1 | 2 | 3 | 4;
          const upstream = state.initState.stages.find(
            (s) => s.stageNum === upstreamNum,
          );
          const upstreamComplete =
            upstream?.status === "success" || upstream?.status === "skipped";

          if (!upstreamComplete) {
            // Upstream not done — block downstream completion
            console.warn(
              `[D512 InitGate] Stage ${stageNum} cannot complete — upstream stage ${upstreamNum} is not yet done (status: ${upstream?.status ?? "unknown"}). Blocking.`,
            );
            // Set to pending (blocked) rather than the requested completion
            const blockedStages = state.initState.stages.map((s) => {
              if (s.stageNum !== stageNum) return s;
              return {
                ...s,
                status: "pending" as InitStageStatus,
                blockingReason: `Blocked: waiting for stage ${upstreamNum} to complete`,
              };
            });
            return { initState: { ...state.initState, stages: blockedStages } };
          }
        }

        const stages = state.initState.stages.map((s) => {
          if (s.stageNum !== stageNum) return s;
          const completedAt =
            status === "success" || status === "failed" || status === "skipped"
              ? Date.now()
              : null;
          const startedAt = status === "in_progress" ? Date.now() : s.startedAt;
          const elapsedMs =
            completedAt !== null && startedAt !== null
              ? completedAt - startedAt
              : null;
          return {
            ...s,
            status,
            startedAt: startedAt ?? s.startedAt,
            completedAt,
            elapsedMs,
            blockingReason:
              blockingReason !== undefined ? blockingReason : s.blockingReason,
          };
        });
        return { initState: { ...state.initState, stages } };
      }),

    setInitOverallStatus: (status, errorSummary = null) =>
      set((state) => ({
        initState: {
          ...state.initState,
          overallStatus: status,
          failedAt:
            status === "failed" || status === "degraded"
              ? Date.now()
              : state.initState.failedAt,
          errorSummary:
            errorSummary !== null ? errorSummary : state.initState.errorSummary,
        },
      })),

    resetInitState: () =>
      set({
        initState: makeInitState(),
        isInitialized: false,
      }),
  }),
);

// ─── SELECTORS ────────────────────────────────────────────────────────────────

export function selectTop5Snapshots(
  state: EngineState,
): CanonicalSymbolSnapshot[] {
  return state.top5
    .map((sym) => state.symbols.get(sym))
    .filter((s): s is CanonicalSymbolSnapshot => s !== undefined);
}

export function selectMacroSnapshots(
  state: EngineState,
): CanonicalSymbolSnapshot[] {
  return state.macroCore
    .map((sym) => state.symbols.get(sym))
    .filter((s): s is CanonicalSymbolSnapshot => s !== undefined);
}

export function selectSymbolsByTier(
  state: EngineState,
  tier: TierClass,
): CanonicalSymbolSnapshot[] {
  const result: CanonicalSymbolSnapshot[] = [];
  for (const [sym, t] of state.tierAssignments) {
    if (t === tier) {
      const snap = state.symbols.get(sym);
      if (snap) result.push(snap);
    }
  }
  return result;
}

export function selectSymbolsByState(
  state: EngineState,
  releaseState: ReleaseState,
): CanonicalSymbolSnapshot[] {
  const result: CanonicalSymbolSnapshot[] = [];
  for (const snap of state.symbols.values()) {
    if (snap.engineTruth.releaseState === releaseState) result.push(snap);
  }
  return result;
}
