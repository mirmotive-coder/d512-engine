// ─── D512 LAYER 5: UIAK SCORING ENGINE ───────────────────────────────────────
// Full 10-component UIAK score with caps, penalties, and reliability metrics.

import {
  TIER_CRITICAL_MIN,
  TIER_HOT_MIN,
  TIER_WARM_MIN,
  UIAK_BAND_MODERATE,
  UIAK_BAND_STRONG,
  UIAK_BAND_WEAK,
  UIAK_WEIGHTS,
} from "../lib/constants";
import type {
  BinanceKline,
  CanonicalSymbolSnapshot,
  TierClass,
  UIAKScores,
} from "../types/d512";

// ─── MATH HELPERS ─────────────────────────────────────────────────────────────

function closes(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.close)).filter(Number.isFinite);
}

function highs(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.high)).filter(Number.isFinite);
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stddev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  const variance = arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length;
  return Math.sqrt(variance);
}

function computeRSI(closes14: number[]): number {
  if (closes14.length < 15) return 50;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes14.length; i++) {
    const diff = closes14[i] - closes14[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }
  const avgGain = mean(gains.slice(-14));
  const avgLoss = mean(losses.slice(-14));
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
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
  const slice = trs.slice(-period);
  return mean(slice);
}

function computeBollingerWidth(
  closeArr: number[],
  period: number,
  multiplier: number,
): number {
  const slice = closeArr.slice(-period);
  if (slice.length < period) return 0;
  const m = mean(slice);
  const sd = stddev(slice);
  const upper = m + multiplier * sd;
  const lower = m - multiplier * sd;
  return m > 0 ? (upper - lower) / m : 0;
}

// ─── UIAK COMPONENTS ─────────────────────────────────────────────────────────

function scoreAsymmetry(klines5m: BinanceKline[]): number {
  const slice = klines5m.slice(-20);
  if (slice.length < 5) return 40;
  let lowerLows = 0;
  let higherHighs = 0;
  for (let i = 1; i < slice.length; i++) {
    const prevLow = Number.parseFloat(slice[i - 1].low);
    const currLow = Number.parseFloat(slice[i].low);
    const prevHigh = Number.parseFloat(slice[i - 1].high);
    const currHigh = Number.parseFloat(slice[i].high);
    if (currLow < prevLow) lowerLows++;
    if (currHigh > prevHigh) higherHighs++;
  }
  const total = lowerLows + higherHighs || 1;
  const lowerLowPct = lowerLows / total;
  if (lowerLowPct >= 0.6) return 90;
  if (lowerLowPct >= 0.5) return 70;
  return 40;
}

function scoreAccumulationQuality(klines5m: BinanceKline[]): number {
  const cl = closes(klines5m);
  if (cl.length < 10) return 30;
  const last = cl[cl.length - 1];
  const bbWidth = computeBollingerWidth(cl, Math.min(20, cl.length), 2);
  if (last <= 0) return 30;
  if (bbWidth < 0.02) return 90;
  if (bbWidth < 0.04) return 70;
  if (bbWidth < 0.06) return 50;
  return 30;
}

function scoreCompressionQuality(klines5m: BinanceKline[]): number {
  if (klines5m.length < 20) return 30;
  const currentATR = computeATR(klines5m.slice(-14), 14);
  const oldATR = computeATR(klines5m.slice(-44, -30), 14);
  if (oldATR === 0) return 30;
  const ratio = currentATR / oldATR;
  if (ratio < 0.5) return 90;
  if (ratio < 0.7) return 70;
  if (ratio < 0.9) return 50;
  return 30;
}

function scoreTriggerProximity(klines5m: BinanceKline[]): number {
  const slice = klines5m.slice(-20);
  if (!slice.length) return 20;
  const highArr = highs(slice);
  const resistance = Math.max(...highArr);
  const cl = closes(slice);
  const current = cl[cl.length - 1];
  if (!current || resistance <= 0 || current <= 0) return 20;
  const distPct = ((resistance - current) / current) * 100;
  if (distPct < 0.5) return 95;
  if (distPct < 1) return 80;
  if (distPct < 2) return 60;
  if (distPct < 5) return 40;
  return 20;
}

function scoreMoveWorthTrading(klines15m: BinanceKline[]): number {
  const last = klines15m[klines15m.length - 1];
  if (!last) return 30;
  const price = Number.parseFloat(last.close);
  if (!price) return 30;
  const atr = computeATR(klines15m.slice(-100), 14);
  const atrRatio = price > 0 ? atr / price : 0;
  if (atrRatio > 0.04) return 90;
  if (atrRatio > 0.02) return 70;
  if (atrRatio > 0.01) return 50;
  return 30;
}

function scoreContinuationPotential(snapshot: CanonicalSymbolSnapshot): number {
  const state = snapshot.engineTruth.releaseState;
  if (state === "EXPANSION_ACTIVE" || state === "CONTINUATION_BUILD") return 90;
  if (state === "SECONDARY_IGNITION") return 85;
  if (state === "IGNITION") return 70;
  if (state === "ENTRY_NOW") return 60;
  if (
    state === "EXHAUST_RISK" ||
    state === "EXIT_PRESSURE" ||
    state === "EXIT_NOW" ||
    state === "BLOW_OFF_RISK"
  )
    return 10;
  return 40;
}

function scoreRoomToExpand(klines15m: BinanceKline[]): number {
  const cl = closes(klines15m);
  if (cl.length < 10) return 50;
  const current = cl[cl.length - 1];
  const high52w = Math.max(...cl);
  if (!current || !high52w) return 50;
  const distPct = ((high52w - current) / current) * 100;
  if (distPct > 20) return 90;
  if (distPct > 10) return 70;
  if (distPct > 5) return 50;
  return 20;
}

function scoreNotTooLate(snapshot: CanonicalSymbolSnapshot): number {
  const state = snapshot.engineTruth.releaseState;
  switch (state) {
    case "IDLE":
      return 100;
    case "BUILDING":
      return 100;
    case "ACCUMULATING":
      return 100;
    case "COMPRESSING":
      return 100;
    case "LOADED":
      return 85;
    case "ARMED":
      return 85;
    case "ENTRY_NOW":
      return 70;
    case "IGNITION":
      return 70;
    case "EXPANSION_ACTIVE":
      return 50;
    case "CONTINUATION_BUILD":
      return 60;
    case "SECONDARY_IGNITION":
      return 55;
    case "PARABOLIC":
      return 30;
    case "BLOW_OFF_RISK":
      return 15;
    case "EXHAUST_RISK":
      return 20;
    case "EXIT_PRESSURE":
      return 10;
    case "EXIT_NOW":
      return 5;
    case "INVALIDATED":
      return 5;
    default:
      return 50;
  }
}

function scoreNotTooSpent(klines1m: BinanceKline[]): number {
  const cl = closes(klines1m);
  const rsi = computeRSI(cl.slice(-15));
  if (rsi < 50) return 100;
  if (rsi < 60) return 80;
  if (rsi < 70) return 60;
  if (rsi < 80) return 40;
  return 10;
}

function scoreReliability(dataCap: number, signalRel: number): number {
  return Math.round(dataCap * signalRel * 100);
}

// ─── CAPS ─────────────────────────────────────────────────────────────────────

export function computeRuntimeCap(snapshot: CanonicalSymbolSnapshot): number {
  const tier = snapshot.engineTruth.tier;
  const health = snapshot.dataTruth.tickerHealth;
  if (health === "NO_DATA") return 0.0;
  if (health === "FETCH_FAILED") return 0.4;
  if (health === "DATA_STALE") return 0.6;
  if (tier === "COLD") return 0.8;
  return 1.0;
}

export function computeDataCap(snapshot: CanonicalSymbolSnapshot): number {
  const healths = [
    snapshot.dataTruth.tickerHealth,
    snapshot.dataTruth.klines5mHealth,
    snapshot.dataTruth.klines1mHealth,
  ];
  if (healths.some((h) => h === "NO_DATA")) return 0.0;
  if (healths.some((h) => h === "FETCH_FAILED")) return 0.4;
  if (healths.some((h) => h === "DATA_STALE")) return 0.6;
  if (healths.some((h) => h === "PARTIAL")) return 0.8;
  return 1.0;
}

export function computeSignalRel(components: number[]): number {
  const highConf = components.filter((c) => c >= 70).length;
  if (highConf >= 7) return 1.0;
  if (highConf >= 5) return 0.8;
  if (highConf >= 3) return 0.6;
  if (highConf >= 1) return 0.4;
  return 0.0;
}

export function computeFinalREL(
  runtimeCap: number,
  dataCap: number,
  signalRel: number,
): number {
  return Math.min(runtimeCap, dataCap) * signalRel;
}

// ─── PENALTIES ────────────────────────────────────────────────────────────────

function computePenalties(snapshot: CanonicalSymbolSnapshot): number {
  let penalty = 0;
  if (snapshot.identity.lane === "MACRO_CORE") penalty -= 20;

  const health = snapshot.dataTruth.tickerHealth;
  if (health === "DATA_STALE") penalty -= 10;
  else if (health === "FETCH_FAILED") penalty -= 20;
  else if (health === "NO_DATA") penalty -= 50;

  const state = snapshot.engineTruth.releaseState;
  if (
    state === "EXHAUST_RISK" ||
    state === "EXIT_PRESSURE" ||
    state === "EXIT_NOW" ||
    state === "BLOW_OFF_RISK"
  )
    penalty -= 15;

  const tc = snapshot.engineTruth.tradabilityClass;
  if (tc === "THIN") penalty -= 10;
  else if (tc === "ILLIQUID" || tc === "INVALID") penalty -= 30;

  return penalty;
}

// ─── MAIN SCORER ──────────────────────────────────────────────────────────────

export function computeUIAK(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
): UIAKScores {
  const w = UIAK_WEIGHTS;

  // Raw component scores (0-100)
  const asymmetry = scoreAsymmetry(klines5m);
  const accumulation = scoreAccumulationQuality(klines5m);
  const compression = scoreCompressionQuality(klines5m);
  const triggerProximity = scoreTriggerProximity(klines5m);
  const moveWorth = scoreMoveWorthTrading(klines15m);
  const continuation = scoreContinuationPotential(snapshot);
  const roomToExpand = scoreRoomToExpand(klines15m);
  const notTooLate = scoreNotTooLate(snapshot);
  const notTooSpent = scoreNotTooSpent(klines1m);

  const runtimeCap = computeRuntimeCap(snapshot);
  const dataCap = computeDataCap(snapshot);
  const componentScores = [
    asymmetry,
    accumulation,
    compression,
    triggerProximity,
    moveWorth,
    continuation,
    roomToExpand,
    notTooLate,
    notTooSpent,
  ];
  const signalRel = computeSignalRel(componentScores);
  const finalREL = computeFinalREL(runtimeCap, dataCap, signalRel);
  const reliability = scoreReliability(dataCap, signalRel);

  // Weighted sum — weights from spec mapped to available components
  // (tradability weight handled via tradability field and penalty)
  const raw =
    (asymmetry * w.asymmetry +
      accumulation * w.accumulation +
      compression * w.compression +
      triggerProximity * w.triggerProximity +
      moveWorth * w.moveWorth +
      continuation * 10 + // continuation potential slot
      roomToExpand * 8 + // room-to-expand slot
      notTooLate * 6 + // not-too-late slot
      notTooSpent * 4 + // not-too-spent slot
      reliability * w.dataValidity) /
    100;

  const penalty = computePenalties(snapshot);
  const capped = raw * finalREL;
  const total = Math.min(100, Math.max(0, Math.round(capped + penalty)));

  // Tradability score (for UIAKScores.tradability field)
  const tc = snapshot.engineTruth.tradabilityClass;
  const tradabilityScore =
    tc === "TRADABLE" ? 20 : tc === "THIN" ? 8 : tc === "ILLIQUID" ? 4 : 0;

  let band: UIAKScores["band"] = "DISQUALIFIED";
  if (total >= UIAK_BAND_STRONG) band = "STRONG";
  else if (total >= UIAK_BAND_MODERATE) band = "MODERATE";
  else if (total >= UIAK_BAND_WEAK) band = "WEAK";

  return {
    tradability: tradabilityScore,
    asymmetry: Math.round((asymmetry * w.asymmetry) / 100),
    accumulation: Math.round((accumulation * w.accumulation) / 100),
    compression: Math.round((compression * w.compression) / 100),
    triggerProximity: Math.round((triggerProximity * w.triggerProximity) / 100),
    moveWorth: Math.round((moveWorth * w.moveWorth) / 100),
    dataValidity: Math.round((reliability * w.dataValidity) / 100),
    total,
    penalty,
    band,
  };
}

// ─── TIER ASSIGNMENT ──────────────────────────────────────────────────────────

export function assignTierFromUIAK(
  snapshot: CanonicalSymbolSnapshot,
  uiak: number,
): TierClass {
  if (
    snapshot.engineTruth.tier === "CRITICAL" &&
    snapshot.engineTruth.releaseState !== "IDLE"
  ) {
    return "CRITICAL";
  }
  if (uiak >= TIER_CRITICAL_MIN) return "CRITICAL";
  if (uiak >= TIER_HOT_MIN) return "HOT";
  if (uiak >= TIER_WARM_MIN) return "WARM";
  return "COLD";
}
