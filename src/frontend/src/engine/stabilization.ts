// ─── D512 LAYER 6: TOP5 STABILIZATION ────────────────────────────────────────
// Hysteresis-buffered Top 5 computation. No rank flipping without confirmation.
// Entry buffer reduced to 2 cycles for faster response to valid candidates.

import { TOP5_COUNT, TOP5_MIN_UIAK } from "../lib/constants";
import type { CanonicalSymbolSnapshot } from "../types/d512";

// ─── TYPES ────────────────────────────────────────────────────────────────────

export interface StabilizationState {
  entryBuffer: Map<string, number>; // symbol → consecutive cycles in top 6
  exitBuffer: Map<string, number>; // symbol → consecutive cycles outside top 6
  lastTop5: string[];
  // Adaptive mode tracking: consecutive cycles with 0 candidates
  zeroCandidateCycles: number;
}

export function makeStabilizationState(): StabilizationState {
  return {
    entryBuffer: new Map(),
    exitBuffer: new Map(),
    lastTop5: [],
    zeroCandidateCycles: 0,
  };
}

// ─── ENTRY / EXIT BUFFER THRESHOLD ───────────────────────────────────────────
// Reduced from 3 → 2 cycles: a symbol consistently in top 6 for 2 cycles enters.
const ENTRY_BUFFER_CYCLES = 2;
const EXIT_BUFFER_CYCLES = 3; // exit is more conservative: 3 consecutive misses

// ─── MAIN FUNCTION ────────────────────────────────────────────────────────────

export function computeStableTop5(
  allSnapshots: CanonicalSymbolSnapshot[],
  currentTop5: string[],
  state: StabilizationState,
  effectiveThreshold?: number, // optional adaptive threshold override
): string[] {
  const threshold = effectiveThreshold ?? TOP5_MIN_UIAK;

  // 1. Filter: RELEASE_UNIVERSE, eligible, meets active threshold
  const eligible = allSnapshots.filter(
    (s) =>
      s.identity.lane === "RELEASE_UNIVERSE" &&
      s.engineTruth.isEligible &&
      s.scoringTruth.uiak.total >= threshold &&
      s.dataTruth.tickerHealth !== "NO_DATA" &&
      s.dataTruth.tickerHealth !== "FETCH_FAILED",
  );

  // Track consecutive zero-candidate cycles for adaptive mode reporting
  if (eligible.length === 0) {
    state.zeroCandidateCycles++;
    return [];
  }
  state.zeroCandidateCycles = 0;

  // 2. Sort by UIAK descending
  const sorted = [...eligible].sort(
    (a, b) => b.scoringTruth.uiak.total - a.scoringTruth.uiak.total,
  );

  const top6Symbols = sorted.slice(0, 6).map((s) => s.identity.symbol);
  const top6Set = new Set(top6Symbols);

  // 3. Update entry buffers
  for (const sym of top6Symbols) {
    if (!currentTop5.includes(sym)) {
      state.entryBuffer.set(sym, (state.entryBuffer.get(sym) ?? 0) + 1);
    } else {
      state.entryBuffer.delete(sym); // already in Top 5, no need to buffer
    }
  }

  // Clean up entry buffers for symbols no longer in top 6
  for (const sym of [...state.entryBuffer.keys()]) {
    if (!top6Set.has(sym)) state.entryBuffer.delete(sym);
  }

  // 4. Update exit buffers for current Top 5 symbols not in top 6
  for (const sym of currentTop5) {
    if (!top6Set.has(sym)) {
      state.exitBuffer.set(sym, (state.exitBuffer.get(sym) ?? 0) + 1);
    } else {
      state.exitBuffer.delete(sym); // back in top 6, reset exit buffer
    }
  }

  // 5. Determine next Top 5
  const result: string[] = [];

  // Keep incumbents that haven't triggered exit threshold
  for (const sym of currentTop5) {
    const exitCycles = state.exitBuffer.get(sym) ?? 0;
    if (top6Set.has(sym) || exitCycles < EXIT_BUFFER_CYCLES) {
      result.push(sym);
    }
  }

  // Add new entrants that have satisfied entry threshold (2 cycles)
  for (const sym of top6Symbols) {
    if (result.includes(sym)) continue;
    const entryCycles = state.entryBuffer.get(sym) ?? 0;
    if (entryCycles >= ENTRY_BUFFER_CYCLES && result.length < TOP5_COUNT) {
      result.push(sym);
      state.entryBuffer.delete(sym);
    }
  }

  // 6. Trim to TOP5_COUNT
  const trimmed = result.slice(0, TOP5_COUNT);

  // 7. Re-sort trimmed list by UIAK, with tie-breaking: swap only if delta > 1.0
  const uiakMap = new Map(
    eligible.map((s) => [s.identity.symbol, s.scoringTruth.uiak.total]),
  );
  trimmed.sort((a, b) => {
    const ua = uiakMap.get(a) ?? 0;
    const ub = uiakMap.get(b) ?? 0;
    const delta = Math.abs(ua - ub);
    if (delta <= 0.5) {
      // Maintain current order
      const ia = currentTop5.indexOf(a);
      const ib = currentTop5.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
    }
    return ub - ua;
  });

  return trimmed;
}

// ─── BUFFER ACCESSORS ─────────────────────────────────────────────────────────

export function computeEntryBuffer(
  symbol: string,
  bufferMap: Map<string, number>,
): number {
  const cycles = bufferMap.get(symbol) ?? 0;
  return Math.max(0, ENTRY_BUFFER_CYCLES - cycles);
}

export function computeExitBuffer(
  symbol: string,
  bufferMap: Map<string, number>,
): number {
  const cycles = bufferMap.get(symbol) ?? 0;
  return Math.max(0, EXIT_BUFFER_CYCLES - cycles);
}
