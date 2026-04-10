// ─── D512 LAYER 6: RELEASE STATE MACHINE ─────────────────────────────────────
// Full 17-state transition logic. All states canonical. No synthetic fallback.
// IMPORTANT: resolveNextState is for RELEASE_UNIVERSE lane ONLY.
// MACRO_CORE lane must use resolveMacroState() — see bottom of file.

import type {
  BinanceKline,
  CanonicalSymbolSnapshot,
  CoefficientSet,
  MacroCoefficients,
  MacroState,
  ReleaseState,
} from "../types/d512";

// ─── MATH HELPERS ─────────────────────────────────────────────────────────────

function closes(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.close)).filter(Number.isFinite);
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function computeMA(prices: number[], period: number): number {
  const slice = prices.slice(-period);
  return slice.length >= period ? mean(slice) : mean(slice);
}

function computeATR(klines: BinanceKline[], period: number): number {
  if (klines.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const h = Number.parseFloat(klines[i].high);
    const l = Number.parseFloat(klines[i].low);
    const pc = Number.parseFloat(klines[i - 1].close);
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  return mean(trs.slice(-period));
}

function computeRSI(prices: number[]): number {
  if (prices.length < 15) return 50;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }
  const avgGain = mean(gains.slice(-14));
  const avgLoss = mean(losses.slice(-14));
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function volumes(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite);
}

// ─── ENTRY COMPONENT SCORES (normalized 0-100) ────────────────────────────────
// Passed from computeEntryFull results into resolveNextState for threshold gating.

export interface EntryComponentScores {
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  moveWorthTrading: number;
  invalidationClarity: number;
  reliability: number;
}

// ─── LIVE TRUTH / DATA DEGRADED CHECK ────────────────────────────────────────
// Checks whether data freshness is acceptable for mature state transitions.
// If degraded, LOADED / ARMED / ENTRY_NOW are forbidden.

function isDataDegraded(snapshot: CanonicalSymbolSnapshot): boolean {
  if (snapshot.dataTruth.tickerHealth !== "DATA_READY") return true;
  if (snapshot.dataTruth.isStale) return true;
  if (
    snapshot.dataTruth.klines1mHealth === "FETCH_FAILED" ||
    snapshot.dataTruth.klines5mHealth === "FETCH_FAILED"
  )
    return true;
  return false;
}

// ─── STATE TRANSITION LOGIC ───────────────────────────────────────────────────

export function resolveNextState(
  current: ReleaseState,
  snapshot: CanonicalSymbolSnapshot,
  coefficients: CoefficientSet,
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
  entryComponents?: EntryComponentScores,
): ReleaseState {
  const { entry, hold, continuation, exit } = coefficients;
  const dataHealth = snapshot.dataTruth.tickerHealth;
  const stateAge = snapshot.engineTruth.stateAge ?? 0;
  const degraded = isDataDegraded(snapshot);

  // Normalize entryComponents — fall back to zero-scores if not provided
  const ec: EntryComponentScores = entryComponents ?? {
    context15m: 0,
    accumulation5m: 0,
    compression5m: 0,
    trigger1m: 0,
    orderflowConfirm: 0,
    moveWorthTrading: 0,
    invalidationClarity: 0,
    reliability: 0,
  };

  // Hard invalidation: any active state
  if (current !== "IDLE" && current !== "INVALIDATED") {
    const inv = computeInvalidationCheck(snapshot, klines1m, klines5m);
    if (inv >= 80) return "INVALIDATED";
  }

  // Invalidated auto-reset
  if (current === "INVALIDATED") {
    if (stateAge > 20) return "IDLE";
    return "INVALIDATED";
  }

  // State decay: no progress for 15+ cycles
  const decayStates: ReleaseState[] = [
    "BUILDING",
    "COMPRESSING",
    "ACCUMULATING",
    "LOADED",
    "ARMED",
  ];
  if (decayStates.includes(current) && stateAge > 15 && entry < 30) {
    return decayTowardIdle(current);
  }

  // ── IDLE → BUILDING ───────────────────────────────────────────────────────
  // Requires EntryCoefficient 30-44 + some structure forming
  function canTransitionBuilding(): boolean {
    if (entry < 30) return false;
    if (dataHealth === "NO_DATA") return false;
    // Some structure must exist
    return ec.accumulation5m >= 20 || ec.compression5m >= 20;
  }

  // ── COMPRESSING vs ACCUMULATING (45-59 range) ─────────────────────────────
  // Choose dominant cause. Neither can advance to LOADED directly.
  function resolveCompressingOrAccumulating(): ReleaseState {
    const compressionDominant =
      ec.compression5m >= 40 && ec.compression5m >= ec.accumulation5m;
    const accumulationDominant =
      ec.accumulation5m >= 40 && ec.accumulation5m > ec.compression5m;
    if (compressionDominant) return "COMPRESSING";
    if (accumulationDominant) return "ACCUMULATING";
    // Both below 40 — stay in current building state
    return current === "IDLE" ? "BUILDING" : current;
  }

  // ── LOADED gate — ALL 8 conditions must be true ───────────────────────────
  function canTransitionLoaded(): boolean {
    if (degraded) return false;
    if (entry < 60) return false;
    if (ec.context15m < 55) return false;
    if (ec.accumulation5m < 60) return false;
    if (ec.compression5m < 50) return false;
    if (ec.trigger1m < 45) return false;
    if (ec.moveWorthTrading < 60) return false;
    if (ec.invalidationClarity < 60) return false;
    if (ec.reliability < 60) return false;
    // At least one confirming condition
    const triggerApproaching = ec.trigger1m >= 45;
    const orderflowNotOpposing = ec.orderflowConfirm >= 40;
    return triggerApproaching || orderflowNotOpposing;
  }

  // ── ARMED gate — ALL conditions must be true ──────────────────────────────
  function canTransitionArmed(): boolean {
    if (degraded) return false;
    if (entry < 72) return false;
    if (ec.context15m < 60) return false;
    if (ec.accumulation5m < 65) return false;
    if (ec.compression5m < 55) return false;
    if (ec.trigger1m < 60) return false; // trigger must be close
    if (ec.moveWorthTrading < 65) return false;
    if (ec.invalidationClarity < 65) return false;
    if (ec.reliability < 65) return false;
    // No strong adverse orderflow
    if (ec.orderflowConfirm < 30) return false;
    return true;
  }

  // ── ENTRY_NOW gate — ALL conditions must be true ──────────────────────────
  function canTransitionEntryNow(): boolean {
    if (degraded) return false;
    if (entry < 80) return false;
    if (ec.context15m < 65) return false;
    if (ec.accumulation5m < 70) return false;
    if (ec.compression5m < 60) return false;
    if (ec.trigger1m < 75) return false; // active trigger truth required
    if (ec.moveWorthTrading < 70) return false;
    if (ec.invalidationClarity < 70) return false;
    if (ec.reliability < 70) return false;
    // Orderflow must not be strongly adverse
    if (ec.orderflowConfirm < 35) return false;
    return true;
  }

  switch (current) {
    case "IDLE":
      if (canTransitionBuilding()) return "BUILDING";
      return "IDLE";

    case "BUILDING":
      // At 45-59 with structure, transition to COMPRESSING or ACCUMULATING
      if (entry >= 45 && entry <= 59) {
        const next = resolveCompressingOrAccumulating();
        if (next !== "BUILDING") return next;
      }
      // If entry drops below 30, decay back
      if (entry < 30) return "IDLE";
      return "BUILDING";

    case "ACCUMULATING":
      // If compression becomes dominant, switch to COMPRESSING
      if (ec.compression5m >= 40 && ec.compression5m > ec.accumulation5m) {
        return "COMPRESSING";
      }
      // Can only advance to LOADED with full gate
      if (canTransitionLoaded()) return "LOADED";
      // If entry drops below 30, decay
      if (entry < 30) return decayTowardIdle(current);
      return "ACCUMULATING";

    case "COMPRESSING":
      // If accumulation becomes dominant, switch to ACCUMULATING
      if (ec.accumulation5m >= 40 && ec.accumulation5m > ec.compression5m) {
        return "ACCUMULATING";
      }
      // Can only advance to LOADED with full gate
      if (canTransitionLoaded()) return "LOADED";
      // If entry drops below 30, decay
      if (entry < 30) return decayTowardIdle(current);
      return "COMPRESSING";

    case "LOADED":
      // Can advance to ARMED only if trigger is strong enough
      if (canTransitionArmed()) return "ARMED";
      // Downgrade if no longer meeting LOADED conditions
      if (!canTransitionLoaded()) return decayTowardIdle(current);
      return "LOADED";

    case "ARMED":
      // Can advance to ENTRY_NOW only with active trigger truth
      if (canTransitionEntryNow()) return "ENTRY_NOW";
      // Downgrade if no longer meeting ARMED conditions
      if (!canTransitionArmed()) return "LOADED";
      return "ARMED";

    case "ENTRY_NOW":
      if (dataHealth !== "DATA_READY") return "ENTRY_NOW";
      if (hasBrokenResistance(klines1m, klines5m)) return "IGNITION";
      return "ENTRY_NOW";

    case "IGNITION":
      if (hold > 60 && isAboveEntryByPct(snapshot, klines1m, 0.003)) {
        return "EXPANSION_ACTIVE";
      }
      return "IGNITION";

    case "EXPANSION_ACTIVE": {
      const cl1m = closes(klines1m);
      const rsi1m = computeRSI(cl1m.slice(-15));
      if (rsi1m > 85 && isPriceUpByPctFromEntry(snapshot, klines1m, 0.03)) {
        return "EXHAUST_RISK";
      }
      if (exit > 60 && hold < 50) return "EXIT_PRESSURE";
      if (continuation > 60 && hasPullbackHeldMA(klines5m))
        return "CONTINUATION_BUILD";
      return "EXPANSION_ACTIVE";
    }

    case "CONTINUATION_BUILD":
      if (hasNewBreakout(klines5m) && continuation > 70)
        return "SECONDARY_IGNITION";
      if (exit > 70 && hold < 35) return "EXIT_PRESSURE";
      return "CONTINUATION_BUILD";

    case "SECONDARY_IGNITION": {
      const cl1mSec = closes(klines1m);
      const rsi1mSec = computeRSI(cl1mSec.slice(-15));
      if (rsi1mSec > 88) return "PARABOLIC";
      if (hold > 55) return "EXPANSION_ACTIVE";
      return "SECONDARY_IGNITION";
    }

    case "PARABOLIC": {
      const blowOff = coefficients.blowOffRisk;
      if (blowOff > 70) return "BLOW_OFF_RISK";
      if (exit > 65) return "EXHAUST_RISK";
      return "PARABOLIC";
    }

    case "BLOW_OFF_RISK":
      if (exit > 75 && hold < 30) return "EXIT_NOW";
      return "BLOW_OFF_RISK";

    case "EXHAUST_RISK":
      if (exit > 70 && hold < 35) return "EXIT_PRESSURE";
      return "EXHAUST_RISK";

    case "EXIT_PRESSURE":
      if (exit >= 80 && hold < 25) return "EXIT_NOW";
      return "EXIT_PRESSURE";

    case "EXIT_NOW":
      return "EXIT_NOW";

    default:
      return current;
  }
}

// ─── TRANSITION HELPERS ───────────────────────────────────────────────────────

function decayTowardIdle(state: ReleaseState): ReleaseState {
  const ladder: ReleaseState[] = [
    "EXIT_NOW",
    "EXIT_PRESSURE",
    "BLOW_OFF_RISK",
    "EXHAUST_RISK",
    "PARABOLIC",
    "SECONDARY_IGNITION",
    "CONTINUATION_BUILD",
    "EXPANSION_ACTIVE",
    "IGNITION",
    "ENTRY_NOW",
    "ARMED",
    "LOADED",
    "COMPRESSING",
    "ACCUMULATING",
    "BUILDING",
    "IDLE",
  ];
  const idx = ladder.indexOf(state);
  return idx >= 0 && idx < ladder.length - 1 ? ladder[idx + 1] : "IDLE";
}

function hasBrokenResistance(
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
): boolean {
  if (!klines1m.length || !klines5m.length) return false;
  const resistance = Math.max(
    ...klines5m.slice(-20).map((k) => Number.parseFloat(k.high)),
  );
  const last1m = Number.parseFloat(klines1m[klines1m.length - 1].close);
  const atr = computeATR(klines5m.slice(-14), 14);
  return last1m > resistance + atr * 0.003;
}

function isAboveEntryByPct(
  snapshot: CanonicalSymbolSnapshot,
  klines1m: BinanceKline[],
  pct: number,
): boolean {
  if (!klines1m.length) return false;
  const entry = snapshot.market.price; // approximate entry as last known price
  const last = Number.parseFloat(klines1m[klines1m.length - 1].close);
  return last > entry * (1 + pct);
}

function isPriceUpByPctFromEntry(
  snapshot: CanonicalSymbolSnapshot,
  klines1m: BinanceKline[],
  pct: number,
): boolean {
  return isAboveEntryByPct(snapshot, klines1m, pct);
}

function hasPullbackHeldMA(klines5m: BinanceKline[]): boolean {
  if (klines5m.length < 25) return false;
  const cl = closes(klines5m);
  const ma20 = computeMA(cl, 20);
  const recent = cl.slice(-5);
  const didDip = recent.some((c) => c < ma20 * 1.005);
  const lastClose = cl[cl.length - 1];
  return didDip && lastClose >= ma20;
}

function hasNewBreakout(klines5m: BinanceKline[]): boolean {
  if (klines5m.length < 10) return false;
  const highs = klines5m.slice(-20, -3).map((k) => Number.parseFloat(k.high));
  const prevHigh = Math.max(...highs);
  const lastClose = Number.parseFloat(klines5m[klines5m.length - 1].close);
  return lastClose > prevHigh;
}

function computeInvalidationCheck(
  snapshot: CanonicalSymbolSnapshot,
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
): number {
  if (!klines1m.length || !klines5m.length) return 0;
  let score = 0;
  const cl1m = closes(klines1m);
  const cl5m = closes(klines5m);
  const support = Math.min(
    ...klines5m.slice(-20).map((k) => Number.parseFloat(k.low)),
  );
  const entryPrice = snapshot.market.price;
  const last = cl1m[cl1m.length - 1];
  const atr = computeATR(klines5m.slice(-14), 14);
  const vols = volumes(klines1m);
  const avgVol = mean(vols.slice(-20));
  const lastVol = vols[vols.length - 1] ?? 0;

  if (last < support) score += 40;
  if (last < entryPrice - 2 * atr) score += 30;
  if (cl5m.length >= 2 && cl5m[cl5m.length - 1] < cl5m[cl5m.length - 2])
    score += 20;
  if (last < Math.min(...cl5m.slice(-5))) score += 10;
  // False invalidation suppression — low volume
  if (lastVol < avgVol * 0.5) score = Math.max(0, score - 15);
  // High volume confirmation
  if (score > 60 && lastVol > avgVol * 1.5) score = Math.min(100, score + 25);

  return score;
}

// ─── STATE META ───────────────────────────────────────────────────────────────

export function computeStateDuration(
  _state: ReleaseState,
  stateEnteredAt: number,
): number {
  return Math.floor((Date.now() - stateEnteredAt) / 1000);
}

export function getStateColor(state: ReleaseState): string {
  switch (state) {
    case "ENTRY_NOW":
    case "EXIT_NOW":
      return "hsl(0 90% 55%)"; // red
    case "ARMED":
    case "LOADED":
      return "hsl(30 95% 55%)"; // orange
    case "COMPRESSING":
    case "ACCUMULATING":
    case "BUILDING":
      return "hsl(50 95% 55%)"; // yellow
    case "EXPANSION_ACTIVE":
    case "IGNITION":
    case "SECONDARY_IGNITION":
      return "hsl(140 70% 50%)"; // green
    case "CONTINUATION_BUILD":
      return "hsl(160 70% 45%)"; // teal-green
    case "PARABOLIC":
      return "hsl(200 80% 55%)"; // bright blue
    case "BLOW_OFF_RISK":
    case "EXHAUST_RISK":
    case "EXIT_PRESSURE":
      return "hsl(280 70% 60%)"; // purple
    case "INVALIDATED":
      return "hsl(0 0% 45%)"; // gray
    case "IDLE":
      return "hsl(220 15% 55%)"; // muted blue-gray
    default:
      return "hsl(220 15% 55%)";
  }
}

export function getReadinessLabel(state: ReleaseState): string {
  switch (state) {
    case "IDLE":
      return "Weak — no valid release path";
    case "BUILDING":
      return "Early structure forming";
    case "ACCUMULATING":
      return "Energy building";
    case "COMPRESSING":
      return "Pressure forming";
    case "LOADED":
      return "Mature setup — trigger not yet active";
    case "ARMED":
      return "Near trigger — awaiting confirmation";
    case "ENTRY_NOW":
      return "Trigger active now";
    case "IGNITION":
      return "Igniting";
    case "EXPANSION_ACTIVE":
      return "Expanding";
    case "CONTINUATION_BUILD":
      return "Continuation Shelf";
    case "SECONDARY_IGNITION":
      return "Secondary Ignition";
    case "PARABOLIC":
      return "Parabolic";
    case "BLOW_OFF_RISK":
      return "Blow-Off Risk";
    case "EXHAUST_RISK":
      return "Exhausting";
    case "EXIT_PRESSURE":
      return "Exit Pressure";
    case "EXIT_NOW":
      return "Exit Now";
    case "INVALIDATED":
      return "Invalidated";
    default:
      return state;
  }
}

// ─── MACRO STATE MACHINE ──────────────────────────────────────────────────────
// MACRO_CORE lane ONLY. Never call resolveNextState() for BTC/ETH/BNB/SOL.
// This resolver consumes MacroCoefficients and produces a MacroState.

export function resolveMacroState(
  macroCoefficients: MacroCoefficients,
  _klines15m: BinanceKline[],
): MacroState {
  const { macroPermission, regimeStrength, releaseBias, compressionBias } =
    macroCoefficients;

  // Regime unclear: insufficient data
  if (regimeStrength < 15 && macroPermission < 15) return "REGIME_UNCLEAR";

  // Strong trend: high permission + high regime strength + high release bias
  if (regimeStrength >= 70 && macroPermission >= 65 && releaseBias >= 60) {
    return "STRONG_TREND";
  }

  // Permitting: permission is high, regime is clear
  if (macroPermission >= 60 && regimeStrength >= 45 && releaseBias >= 50) {
    return "PERMITTING";
  }

  // Building pressure: permission moderate, compression accumulating
  if (compressionBias >= 55 && macroPermission >= 35) {
    return "BUILDING_PRESSURE";
  }

  // Compressing: high compression bias, lower permission (potential energy)
  if (compressionBias >= 40 && regimeStrength >= 20) {
    return "COMPRESSING";
  }

  // Exhausting: regime was strong but release bias dropping + high regime
  if (regimeStrength >= 55 && releaseBias < 35 && macroPermission < 40) {
    return "EXHAUSTING";
  }

  // Ranging: low compression, low regime strength
  if (regimeStrength < 30 && compressionBias < 30) {
    return "RANGING";
  }

  // Default: ranging with moderate conditions
  return "RANGING";
}

export function getMacroStateLabel(state: MacroState): string {
  switch (state) {
    case "REGIME_UNCLEAR":
      return "Regime Unclear";
    case "RANGING":
      return "Ranging";
    case "COMPRESSING":
      return "Compressing";
    case "BUILDING_PRESSURE":
      return "Building Pressure";
    case "PERMITTING":
      return "Permitting";
    case "STRONG_TREND":
      return "Strong Trend";
    case "EXHAUSTING":
      return "Exhausting";
  }
}

export function getMacroStateColor(state: MacroState): string {
  switch (state) {
    case "PERMITTING":
    case "STRONG_TREND":
      return "hsl(140 70% 50%)"; // green
    case "BUILDING_PRESSURE":
    case "COMPRESSING":
      return "hsl(50 95% 55%)"; // yellow
    case "EXHAUSTING":
      return "hsl(280 70% 60%)"; // purple
    case "RANGING":
      return "hsl(220 15% 55%)"; // muted blue-gray
    case "REGIME_UNCLEAR":
      return "hsl(0 0% 45%)"; // gray
  }
}
