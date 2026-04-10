// ─── D512 LAYER 6: COEFFICIENT COMPUTATIONS ──────────────────────────────────
// EntryCoefficient, HoldCoefficient, ContinuationCoefficient, ExitCoefficient,
// BlowOffRisk, InvalidationCoefficient — full implementations.
// Macro-specific coefficients (MacroPermission, RegimeStrength, ReleaseBias,
// CompressionBias) — used ONLY for MACRO_CORE lane symbols.

import type {
  BinanceKline,
  BinanceTicker24h,
  CanonicalSymbolSnapshot,
  CoefficientSet,
  EntryComponentScore,
  ExitBreakdown,
  ExitComponentScore,
  HoldBreakdown,
  HoldComponentScore,
  MacroCoefficients,
  MacroState,
  WhyNowBreakdown,
} from "../types/d512";

// ─── SHARED MATH ─────────────────────────────────────────────────────────────

function closes(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.close)).filter(Number.isFinite);
}

function vols(klines: BinanceKline[]): number[] {
  return klines.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite);
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function computeMA(prices: number[], period: number): number {
  const slice = prices.slice(-period);
  return mean(slice);
}

function computeEMA(prices: number[], period: number): number {
  if (!prices.length) return 0;
  const k = 2 / (period + 1);
  let ema = prices[0];
  for (let i = 1; i < prices.length; i++) {
    ema = prices[i] * k + ema * (1 - k);
  }
  return ema;
}

function computeSlope(prices: number[]): number {
  // Linear regression slope over last N prices, normalized to price level
  if (prices.length < 3) return 0;
  const n = prices.length;
  const xMean = (n - 1) / 2;
  const yMean = mean(prices);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (prices[i] - yMean);
    den += (i - xMean) ** 2;
  }
  if (!den || !yMean) return 0;
  return num / den / yMean; // normalized slope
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

function computeBollingerBands(
  prices: number[],
  period: number,
  mult: number,
): { upper: number; mid: number; lower: number } {
  const slice = prices.slice(-period);
  if (!slice.length) return { upper: 0, mid: 0, lower: 0 };
  const m = mean(slice);
  const variance = slice.reduce((s, x) => s + (x - m) ** 2, 0) / slice.length;
  const sd = Math.sqrt(variance);
  return { upper: m + mult * sd, mid: m, lower: m - mult * sd };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

// ─── ENTRY COMPONENT FUNCTIONS ───────────────────────────────────────────────
// Each returns { score: 0-100, reason: string }.
// All handle empty/null klines gracefully — return 0 + "No data" when input is empty.

// Component 1: Context 15m — trend alignment on higher timeframe
function computeContext15m(klines15m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines15m.length < 10) return { score: 0, reason: "No 15m data" };

  const cl = closes(klines15m);
  const last = cl[cl.length - 1];

  // EMA alignment: fast(9) vs slow(21)
  const fast = computeEMA(cl.slice(-30), 9);
  const slow = computeEMA(cl.slice(-30), 21);
  const pct = slow > 0 ? Math.abs(fast - slow) / slow : 0;

  let score = 0;
  const emaBullish = fast > slow;
  const emaNeutral = pct < 0.02;

  if (emaBullish) {
    score += 40;
  } else if (emaNeutral) {
    score += 20;
  }

  // Higher lows check: last 3 bars
  let higherLowsConfirmed = false;
  if (cl.length >= 4) {
    const lows3 = klines15m
      .slice(-3)
      .map((k) => Number.parseFloat(k.low))
      .filter(Number.isFinite);
    if (lows3.length === 3 && lows3[1] > lows3[0] && lows3[2] > lows3[1]) {
      score += 20;
      higherLowsConfirmed = true;
    }
  }

  // Price above midpoint of last 20 bars
  let priceAboveMidpoint = false;
  if (cl.length >= 20) {
    const mid = mean(cl.slice(-20));
    if (last > mid) {
      score += 20;
      priceAboveMidpoint = true;
    }
  }

  score = clamp(score, 0, 100);

  // Build reason string — structural conclusion first, EMA is secondary context
  let primaryDesc: string;
  if (score >= 65) {
    primaryDesc =
      "Bullish structure confirmed — trend bias aligned, expansion room present";
  } else if (score >= 50) {
    primaryDesc = "Neutral structure — trend direction unclear, setup forming";
  } else if (score >= 35) {
    primaryDesc = "Weak structure — limited expansion room, bias uncertain";
  } else {
    primaryDesc = "Hostile context — bearish pressure or broken structure";
  }

  const subReasons: string[] = [];
  if (higherLowsConfirmed) subReasons.push("Higher lows confirmed");
  if (!emaBullish && !emaNeutral) subReasons.push("Recent bearish cross");
  if (priceAboveMidpoint) subReasons.push("Price above midpoint");

  const reason =
    subReasons.length > 0
      ? `${primaryDesc}. ${subReasons.join(", ")}`
      : primaryDesc;

  return { score, reason };
}

// Component 2: Accumulation 5m — volume balance on intermediate timeframe
function computeAccumulation5m(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 5) return { score: 0, reason: "No 5m data" };

  const last30 = klines5m.slice(-30);
  let upVol = 0;
  let downVol = 0;

  for (const k of last30) {
    const o = Number.parseFloat(k.open);
    const c = Number.parseFloat(k.close);
    const v = Number.parseFloat(k.volume);
    if (!Number.isFinite(o) || !Number.isFinite(c) || !Number.isFinite(v))
      continue;
    if (c >= o) upVol += v;
    else downVol += v;
  }

  const total = upVol + downVol;
  const ratio = total > 0 ? upVol / total : 0.5;

  let base: number;
  let ratioLabel: string;
  if (ratio > 0.65) {
    base = 80;
    ratioLabel = "strong";
  } else if (ratio > 0.55) {
    base = 55;
    ratioLabel = "moderate";
  } else if (ratio > 0.45) {
    base = 30;
    ratioLabel = "neutral";
  } else {
    base = 0;
    ratioLabel = "weak";
  }

  // Volume trend bonus: last 5 bars trending higher
  let bonus = 0;
  if (klines5m.length >= 6) {
    const lastVols = klines5m
      .slice(-5)
      .map((k) => Number.parseFloat(k.volume))
      .filter(Number.isFinite);
    let increasing = 0;
    for (let i = 1; i < lastVols.length; i++) {
      if (lastVols[i] > lastVols[i - 1]) increasing++;
    }
    bonus = Math.round((increasing / 4) * 20);
  }

  const score = clamp(base + bonus, 0, 100);
  return {
    score,
    reason: `${ratioLabel} (${(ratio * 100).toFixed(0)}% up-vol)`,
  };
}

// Component 3: Compression 5m — ATR contraction on intermediate timeframe
function computeCompression5m(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 10) return { score: 0, reason: "No 5m data" };

  const last20 = klines5m.slice(-20);
  const bars5 = last20.slice(-5);
  const bars15 = last20.slice(0, 15);

  const atr5 = mean(
    bars5
      .slice(1)
      .map((k, i) =>
        Math.max(
          Number.parseFloat(k.high) - Number.parseFloat(k.low),
          Math.abs(
            Number.parseFloat(k.high) - Number.parseFloat(bars5[i].close),
          ),
          Math.abs(
            Number.parseFloat(k.low) - Number.parseFloat(bars5[i].close),
          ),
        ),
      )
      .filter(Number.isFinite),
  );

  const atr15 = mean(
    bars15
      .slice(1)
      .map((k, i) =>
        Math.max(
          Number.parseFloat(k.high) - Number.parseFloat(k.low),
          Math.abs(
            Number.parseFloat(k.high) - Number.parseFloat(bars15[i].close),
          ),
          Math.abs(
            Number.parseFloat(k.low) - Number.parseFloat(bars15[i].close),
          ),
        ),
      )
      .filter(Number.isFinite),
  );

  const allAtr = mean([atr5, atr15]);
  const ratio = allAtr > 0 ? atr5 / allAtr : 1;

  let base: number;
  let compressionLabel: string;
  if (ratio < 0.5) {
    base = 80;
    compressionLabel = "strong compression";
  } else if (ratio < 0.7) {
    base = 55;
    compressionLabel = "moderate compression";
  } else if (ratio < 0.9) {
    base = 30;
    compressionLabel = "mild compression";
  } else {
    base = 0;
    compressionLabel = "expanding";
  }

  // Convergence bonus: each of last 5 bar ranges < prior
  let bonus = 0;
  if (bars5.length >= 2) {
    const ranges = bars5
      .map((k) => Number.parseFloat(k.high) - Number.parseFloat(k.low))
      .filter(Number.isFinite);
    let converging = 0;
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i] < ranges[i - 1]) converging++;
    }
    if (converging >= 3) bonus = 10;
  }

  const score = clamp(base + bonus, 0, 100);
  return { score, reason: `${compressionLabel} (ratio ${ratio.toFixed(2)})` };
}

// Component 4: Trigger 1m — recent high-volume bullish bar
function computeTrigger1m(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 5) return { score: 0, reason: "No 1m data" };

  const last20 = klines1m.slice(-20);
  const avgVol = mean(
    last20.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
  );
  const avgRange = mean(
    last20
      .map((k) => Number.parseFloat(k.high) - Number.parseFloat(k.low))
      .filter(Number.isFinite),
  );

  if (avgVol === 0) return { score: 0, reason: "Zero volume" };

  // Find the most recent trigger bar (from newest to oldest)
  let triggerBarsAgo = -1;
  let triggerVolRatio = 0;

  for (let i = last20.length - 1; i >= 0; i--) {
    const k = last20[i];
    const o = Number.parseFloat(k.open);
    const c = Number.parseFloat(k.close);
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const v = Number.parseFloat(k.volume);
    if (!Number.isFinite(o) || !Number.isFinite(c) || !Number.isFinite(v))
      continue;

    const volRatio = v / avgVol;
    const range = h - l;
    const isBullish = c > o;
    const strongRange = range > 0.8 * avgRange;

    if (volRatio >= 1.5 && isBullish && strongRange) {
      triggerBarsAgo = last20.length - 1 - i;
      triggerVolRatio = volRatio;
      break;
    }
  }

  if (triggerBarsAgo === -1) {
    return { score: 15, reason: "No trigger bar in last 20 bars" };
  }

  // Recency score
  let recencyBase: number;
  if (triggerBarsAgo <= 2) recencyBase = 90;
  else if (triggerBarsAgo <= 6) recencyBase = 65;
  else if (triggerBarsAgo <= 14) recencyBase = 35;
  else recencyBase = 15;

  // Strength bonus from volume ratio
  const strengthBonus = clamp((triggerVolRatio - 1.5) * 10, 0, 10);
  const score = clamp(recencyBase + strengthBonus, 0, 100);

  return {
    score,
    reason: `Trigger ${triggerBarsAgo}b ago — vol ${triggerVolRatio.toFixed(1)}x avg`,
  };
}

// Component 5: Orderflow Confirm — buy-side pressure on 1m
function computeOrderflowConfirm(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 5) return { score: 0, reason: "No 1m data" };

  const last10 = klines1m.slice(-10);
  let weightedPositive = 0;
  let weightedTotal = 0;

  for (let i = 0; i < last10.length; i++) {
    const k = last10[i];
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const c = Number.parseFloat(k.close);
    const o = Number.parseFloat(k.open);
    const v = Number.parseFloat(k.volume);
    if (
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      !Number.isFinite(v)
    )
      continue;

    const range = h - l;
    const buyFraction =
      range > 0
        ? c > o
          ? 0.5 + 0.5 * ((c - l) / range)
          : 0.5 * ((c - l) / range)
        : 0.5;

    const buyVol = v * buyFraction;
    const sellVol = v - buyVol;
    const delta = buyVol - sellVol;

    // Recent bars (last 3) count double
    const w = i >= last10.length - 3 ? 2 : 1;
    if (delta > 0) weightedPositive += w;
    weightedTotal += w;
  }

  const positiveRatio =
    weightedTotal > 0 ? weightedPositive / weightedTotal : 0.5;

  let score: number;
  let label: string;
  if (positiveRatio >= 0.7) {
    score = 85;
    label = "strong buy flow";
  } else if (positiveRatio >= 0.6) {
    score = 65;
    label = "moderate buy flow";
  } else if (positiveRatio >= 0.5) {
    score = 45;
    label = "neutral flow";
  } else {
    score = 20;
    label = "sell-side dominant";
  }

  return {
    score: clamp(score, 0, 100),
    reason: `${label} (${(positiveRatio * 100).toFixed(0)}% positive)`,
  };
}

// Component 6: Bullish Divergence — volume strength vs price momentum
function computeBullishDivergence(
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
): { score: number; reason: string } {
  if (klines5m.length < 5 && klines1m.length < 5) {
    return { score: 0, reason: "No data" };
  }

  let score = 20; // baseline: no divergence
  let reason = "No divergence detected";

  // 5m check: last 2 swing lows — price lower but volume/body higher?
  if (klines5m.length >= 10) {
    const last10_5m = klines5m.slice(-10);
    // Find local lows: bars where low < neighbours on both sides
    const swingLows: Array<{
      idx: number;
      low: number;
      vol: number;
      body: number;
    }> = [];
    for (let i = 1; i < last10_5m.length - 1; i++) {
      const prev = Number.parseFloat(last10_5m[i - 1].low);
      const curr = Number.parseFloat(last10_5m[i].low);
      const next = Number.parseFloat(last10_5m[i + 1].low);
      if (curr < prev && curr < next) {
        swingLows.push({
          idx: i,
          low: curr,
          vol: Number.parseFloat(last10_5m[i].volume),
          body: Math.abs(
            Number.parseFloat(last10_5m[i].close) -
              Number.parseFloat(last10_5m[i].open),
          ),
        });
      }
    }

    if (swingLows.length >= 2) {
      const sl1 = swingLows[swingLows.length - 2];
      const sl2 = swingLows[swingLows.length - 1];
      const priceLower = sl2.low < sl1.low;
      const volHigher = sl2.vol > sl1.vol * 1.1;
      const bodyHigher = sl2.body > sl1.body * 1.05;

      if (priceLower && (volHigher || bodyHigher)) {
        score = 80;
        reason = "Bullish vol divergence on 5m swing lows";
      } else if (priceLower && !volHigher) {
        score = 30;
        reason = "No volume confirmation at 5m lows";
      }
    }
  }

  // 1m check: last 3 bars — price at/below prior low but up-volume increasing
  if (klines1m.length >= 6 && score < 60) {
    const last6 = klines1m.slice(-6);
    const priorLow = Math.min(
      ...last6
        .slice(0, 3)
        .map((k) => Number.parseFloat(k.low))
        .filter(Number.isFinite),
    );
    const recentBars = last6.slice(3);

    let upVolTrend = 0;
    for (let i = 1; i < recentBars.length; i++) {
      const prev = recentBars[i - 1];
      const curr = recentBars[i];
      const prevC = Number.parseFloat(prev.close);
      const prevO = Number.parseFloat(prev.open);
      const currC = Number.parseFloat(curr.close);
      const currO = Number.parseFloat(curr.open);
      const prevVol = Number.parseFloat(prev.volume);
      const currVol = Number.parseFloat(curr.volume);

      const prevUp = prevC > prevO;
      const currUp = currC > currO;
      if (prevUp && currUp && currVol > prevVol) upVolTrend++;
    }

    const atOrBelowLow = recentBars.some(
      (k) => Number.parseFloat(k.low) <= priorLow * 1.002,
    );

    if (atOrBelowLow && upVolTrend > 0) {
      score = Math.max(score, 55);
      reason = "1m up-volume increasing near prior low";
    }
  }

  // Negative divergence: new high with declining volume = bearish signal
  if (klines1m.length >= 10 && score < 40) {
    const last10 = klines1m.slice(-10);
    const recentHigh = Math.max(
      ...last10
        .slice(-3)
        .map((k) => Number.parseFloat(k.high))
        .filter(Number.isFinite),
    );
    const priorHigh = Math.max(
      ...last10
        .slice(0, 7)
        .map((k) => Number.parseFloat(k.high))
        .filter(Number.isFinite),
    );
    const avgVol = mean(
      last10
        .slice(0, 7)
        .map((k) => Number.parseFloat(k.volume))
        .filter(Number.isFinite),
    );
    const recentVol = mean(
      last10
        .slice(-3)
        .map((k) => Number.parseFloat(k.volume))
        .filter(Number.isFinite),
    );

    if (recentHigh >= priorHigh && recentVol < avgVol * 0.75) {
      score = 10;
      reason = "Negative divergence: new high, declining volume";
    }
  }

  return { score: clamp(score, 0, 100), reason };
}

// Component 7: Move Worth Trading — reward/risk from current price
function computeMoveWorthTrading(
  klines1m: BinanceKline[],
  currentPrice: number,
): { score: number; reason: string } {
  if (klines1m.length < 5 || currentPrice <= 0) {
    return { score: 0, reason: "No data" };
  }

  const last30 = klines1m.slice(-30);
  const avgRange = mean(
    last30
      .map((k) => Number.parseFloat(k.high) - Number.parseFloat(k.low))
      .filter(Number.isFinite),
  );

  if (avgRange <= 0) return { score: 0, reason: "Zero range" };

  // Conservative potential: 4x avg range from current price
  const potentialMove = 4 * avgRange;
  // Invalidation: 1.5x range below current
  const invalidation = 1.5 * avgRange;

  const rr = invalidation > 0 ? potentialMove / invalidation : 0;
  const targetPct = (potentialMove / currentPrice) * 100;
  const invPct = (invalidation / currentPrice) * 100;

  let score: number;
  if (rr >= 2.5) score = 85;
  else if (rr >= 1.8) score = 65;
  else if (rr >= 1.2) score = 45;
  else score = 20;

  return {
    score: clamp(score, 0, 100),
    reason: `R/R ~${rr.toFixed(1)}: target +${targetPct.toFixed(1)}%, inv -${invPct.toFixed(1)}%`,
  };
}

// Component 8: Invalidation Clarity — clear structural invalidation level
function computeInvalidationClarity(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  currentPrice: number,
): { score: number; reason: string } {
  if (klines5m.length < 5) {
    return { score: 0, reason: "No 5m data" };
  }

  const last10_5m = klines5m.slice(-10);

  // Find confirmed swing low: a bar where 2 subsequent bars have higher lows
  let swingLowPrice: number | null = null;

  for (let i = 0; i < last10_5m.length - 2; i++) {
    const currLow = Number.parseFloat(last10_5m[i].low);
    const nextLow1 = Number.parseFloat(last10_5m[i + 1].low);
    const nextLow2 = Number.parseFloat(last10_5m[i + 2].low);

    if (
      Number.isFinite(currLow) &&
      Number.isFinite(nextLow1) &&
      Number.isFinite(nextLow2) &&
      nextLow1 > currLow &&
      nextLow2 > currLow
    ) {
      // Confirmed swing low — take the most recent one
      swingLowPrice = currLow;
    }
  }

  if (swingLowPrice === null || currentPrice <= 0) {
    return { score: 25, reason: "No clear swing low identifiable" };
  }

  const distPct = ((currentPrice - swingLowPrice) / currentPrice) * 100;

  let base: number;
  let distLabel: string;
  if (distPct <= 3) {
    base = 80;
    distLabel = "clear";
  } else if (distPct <= 7) {
    base = 55;
    distLabel = "moderate dist";
  } else {
    base = 30;
    distLabel = "distant";
  }

  // 1m confirmation bonus: recent 1m lows confirm the swing low level
  let bonus = 0;
  if (klines1m.length >= 5) {
    const recent1mLow = Math.min(
      ...klines1m
        .slice(-5)
        .map((k) => Number.parseFloat(k.low))
        .filter(Number.isFinite),
    );
    const swingLowRange = swingLowPrice * 0.005; // within 0.5%
    if (Math.abs(recent1mLow - swingLowPrice) <= swingLowRange) bonus = 10;
  }

  const score = clamp(base + bonus, 0, 100);
  return {
    score,
    reason: `Swing low ${distPct.toFixed(1)}% away (${distLabel})`,
  };
}

// Component 9: Reliability — data health penalty score
function computeReliability(snapshot: CanonicalSymbolSnapshot): {
  score: number;
  reason: string;
} {
  let score = 100;
  const reasons: string[] = [];

  if (snapshot.dataTruth.klines15mHealth !== "DATA_READY") {
    score -= 25;
    reasons.push("15m unavailable");
  }
  if (snapshot.dataTruth.klines5mHealth !== "DATA_READY") {
    score -= 20;
    reasons.push("5m unavailable");
  }
  if (snapshot.dataTruth.klines1mHealth !== "DATA_READY") {
    score -= 15;
    reasons.push("1m unavailable");
  }
  if (snapshot.identity.tfMode === "EARLY_LISTING") {
    score -= 20;
    reasons.push("early listing cap");
  }
  if (snapshot.identity.isNew) {
    score -= 10;
    reasons.push("new listing");
  }

  score = clamp(score, 0, 100);
  const reason = reasons.length ? reasons.join(", ") : "full data health";
  return { score, reason };
}

// ─── ENTRY COEFFICIENT (FULL COMPONENT BREAKDOWN) ─────────────────────────────

export interface EntryResult {
  score: number;
  whyNow: WhyNowBreakdown;
}

const ENTRY_WEIGHTS: Array<{ name: string; weight: number }> = [
  { name: "Context 15m", weight: 0.15 },
  { name: "Accumulation 5m", weight: 0.15 },
  { name: "Compression 5m", weight: 0.12 },
  { name: "Trigger 1m", weight: 0.13 },
  { name: "Orderflow Confirm", weight: 0.13 },
  { name: "Bullish Divergence", weight: 0.1 },
  { name: "Move Worth Trading", weight: 0.1 },
  { name: "Invalidation Clarity", weight: 0.07 },
  { name: "Reliability", weight: 0.05 },
];

export function computeEntryFull(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  snapshot: CanonicalSymbolSnapshot,
): EntryResult {
  const currentPrice = snapshot.market.price;

  // Raw results per component
  const raw = [
    computeContext15m(klines15m),
    computeAccumulation5m(klines5m),
    computeCompression5m(klines5m),
    computeTrigger1m(klines1m),
    computeOrderflowConfirm(klines1m),
    computeBullishDivergence(klines1m, klines5m),
    computeMoveWorthTrading(klines1m, currentPrice),
    computeInvalidationClarity(klines5m, klines1m, currentPrice),
    computeReliability(snapshot),
  ];

  // Build component scores array
  const components: EntryComponentScore[] = ENTRY_WEIGHTS.map((w, i) => {
    const r = raw[i];
    const isNoData = r.reason === "No data" || r.reason.startsWith("No ");

    // If critical input is missing and score is 0, mark not_computed
    const status: EntryComponentScore["status"] =
      isNoData && r.score === 0 ? "not_computed" : "computed";

    return {
      name: w.name,
      score: r.score,
      weight: w.weight,
      weightedScore: Math.round(r.score * w.weight * 100) / 100,
      reason: r.reason,
      status,
    };
  });

  // Volume bonus from ticker
  let volumeBonus = 0;
  if (ticker && klines15m.length >= 20) {
    const klVols = klines15m
      .slice(-20)
      .map((k) => Number.parseFloat(k.quoteVolume));
    const avgDayVol = mean(klVols) * 96;
    const vol24h = Number.parseFloat(ticker.quoteVolume);
    if (avgDayVol > 0 && vol24h > avgDayVol * 1.5) volumeBonus = 5;
  }

  // Weighted aggregate
  const weighted = components.reduce((sum, c) => sum + c.score * c.weight, 0);

  // Volatility penalty
  let volPenalty = 0;
  if (ticker) {
    const chg = Math.abs(Number.parseFloat(ticker.priceChangePercent));
    if (chg > 8) volPenalty = 10;
  }

  // Ticker health penalty
  const tickerPenalty =
    snapshot.dataTruth.tickerHealth !== "DATA_READY" ? 15 : 0;

  const score = clamp(
    Math.round(weighted + volumeBonus - volPenalty - tickerPenalty),
    0,
    100,
  );

  // Dominant signal: highest weighted contribution among computed components
  const computed = components.filter((c) => c.status === "computed");
  const dominant =
    computed.length > 0
      ? computed.reduce((a, b) => (b.weightedScore > a.weightedScore ? b : a))
          .name
      : "—";

  // Weakest link: lowest scored among computed components
  const weakest =
    computed.length > 0
      ? computed.reduce((a, b) => (b.score < a.score ? b : a)).name
      : "—";

  return {
    score,
    whyNow: {
      components,
      entryCoefficient: score,
      dominantSignal: dominant,
      weakestLink: weakest,
    },
  };
}

// ─── ENTRY COEFFICIENT (legacy scalar — used by computeAllCoefficients) ───────

export function computeEntryCoefficient(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  snapshot: CanonicalSymbolSnapshot,
): number {
  return computeEntryFull(klines15m, klines5m, klines1m, ticker, snapshot)
    .score;
}

// ─── HOLD COMPONENT FUNCTIONS ────────────────────────────────────────────────

function computeExpansionHealth(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  currentPrice: number,
): { score: number; reason: string } {
  if (!klines5m.length) return { score: 0, reason: "No 5m data" };
  const last10 = klines5m.slice(-10);
  const cl10 = last10
    .map((k) => Number.parseFloat(k.close))
    .filter(Number.isFinite);
  if (!cl10.length || currentPrice <= 0)
    return { score: 0, reason: "No price data" };
  const entryZone = Math.min(...cl10);
  const expansionPct = ((currentPrice - entryZone) / entryZone) * 100;
  let base: number;
  let label: string;
  if (expansionPct > 2) {
    base = 80;
    label = "strong expansion";
  } else if (expansionPct > 0.5) {
    base = 60;
    label = "moderate expansion";
  } else if (expansionPct >= -0.5) {
    base = 40;
    label = "at zone";
  } else {
    base = 15;
    label = "below entry zone";
  }
  let bonus = 0;
  if (klines1m.length >= 3) {
    if (klines1m.slice(-3).every((k) => Number.parseFloat(k.close) > entryZone))
      bonus = 10;
  }
  return {
    score: clamp(base + bonus, 0, 100),
    reason: `${label} (+${expansionPct.toFixed(1)}% from zone)`,
  };
}

function computeOrderflowPersistence(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 10) return { score: 0, reason: "No 1m data" };
  const last15 = klines1m.slice(-15);
  const avgVol =
    mean(
      last15.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
    ) || 1;
  const deltas: number[] = [];
  for (const k of last15) {
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const c = Number.parseFloat(k.close);
    const o = Number.parseFloat(k.open);
    const v = Number.parseFloat(k.volume);
    if (!Number.isFinite(h) || !Number.isFinite(v)) continue;
    const range = h - l;
    const bf =
      range > 0
        ? c > o
          ? 0.5 + 0.5 * ((c - l) / range)
          : 0.5 * ((c - l) / range)
        : 0.5;
    deltas.push(v * bf - v * (1 - bf));
  }
  if (!deltas.length) return { score: 0, reason: "No delta data" };
  let score = 0;
  const reasons: string[] = [];
  if (deltas.reduce((a, b) => a + b, 0) > 0) {
    score += 40;
    reasons.push("cum+ delta");
  }
  if (
    deltas.length >= 10 &&
    mean(deltas.slice(-5)) > mean(deltas.slice(0, 5))
  ) {
    score += 30;
    reasons.push("delta rising");
  }
  const hasSpike = last15.some((k) => {
    const v = Number.parseFloat(k.volume);
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const c = Number.parseFloat(k.close);
    const o = Number.parseFloat(k.open);
    if (!Number.isFinite(v) || !Number.isFinite(h)) return false;
    const range = h - l;
    const bf =
      range > 0
        ? c > o
          ? 0.5 + 0.5 * ((c - l) / range)
          : 0.5 * ((c - l) / range)
        : 0.5;
    return v * (1 - bf) > 2 * avgVol;
  });
  if (!hasSpike) {
    score += 30;
    reasons.push("no sell spike");
  }
  return {
    score: clamp(score, 0, 100),
    reason: reasons.length ? reasons.join(", ") : "weak persistence",
  };
}

function computeStructureIntegrity5m(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 5) return { score: 0, reason: "No 5m data" };
  const last20 = klines5m.slice(-20);
  const swingLows: number[] = [];
  for (let i = 1; i < last20.length - 1; i++) {
    const prev = Number.parseFloat(last20[i - 1].low);
    const curr = Number.parseFloat(last20[i].low);
    const next = Number.parseFloat(last20[i + 1].low);
    if (
      Number.isFinite(prev) &&
      Number.isFinite(curr) &&
      Number.isFinite(next) &&
      prev > curr &&
      next > curr
    )
      swingLows.push(curr);
  }
  if (swingLows.length < 2)
    return { score: 40, reason: "Insufficient swing lows" };
  let ascending = 0;
  for (let i = 1; i < swingLows.length; i++) {
    if (swingLows[i] > swingLows[i - 1]) ascending++;
  }
  const r3 = swingLows.slice(-3);
  if (r3.length >= 3 && r3[1] > r3[0] && r3[2] > r3[1])
    return { score: 85, reason: "3 ascending swing lows" };
  if (ascending >= 2) return { score: 65, reason: "2 ascending swing lows" };
  if (ascending >= 1) return { score: 40, reason: "1 ascending swing low" };
  return { score: 15, reason: "lower lows — structure broken" };
}

function computePullbackQuality(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
): { score: number; reason: string } {
  if (klines5m.length < 5) return { score: 0, reason: "No 5m data" };
  const last10 = klines5m.slice(-10);
  const atr5m = computeATR(klines5m.slice(-20), 14);
  if (atr5m <= 0) return { score: 40, reason: "ATR zero" };
  const localHigh = Math.max(
    ...last10.map((k) => Number.parseFloat(k.high)).filter(Number.isFinite),
  );
  const localLow = Math.min(
    ...last10.map((k) => Number.parseFloat(k.low)).filter(Number.isFinite),
  );
  const depthInATR = (localHigh - localLow) / atr5m;
  let base: number;
  let label: string;
  if (depthInATR < 0.5) {
    base = 85;
    label = "shallow pullback";
  } else if (depthInATR < 1) {
    base = 68;
    label = "moderate pullback";
  } else if (depthInATR < 2) {
    base = 40;
    label = "deep pullback";
  } else {
    base = 15;
    label = "very deep pullback";
  }
  const avgVol = mean(
    klines5m
      .slice(-20)
      .map((k) => Number.parseFloat(k.volume))
      .filter(Number.isFinite),
  );
  if (avgVol > 0) {
    const pbBars = last10.filter(
      (k) => Number.parseFloat(k.close) < Number.parseFloat(k.open),
    );
    if (pbBars.length > 0) {
      const pbAvg = mean(
        pbBars.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
      );
      if (pbAvg < avgVol * 0.7) {
        base = clamp(base + 15, 0, 100);
        label += ", low-vol pullback";
      }
    }
  }
  void klines1m;
  return { score: clamp(base, 0, 100), reason: label };
}

function computeVolumeContinuation(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 5) return { score: 0, reason: "No 5m data" };
  const last20 = klines5m.slice(-20);
  const avgVol = mean(
    last20.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
  );
  if (avgVol <= 0) return { score: 30, reason: "Zero volume" };
  const contVols: number[] = [];
  for (let i = 1; i < last20.length; i++) {
    const c = Number.parseFloat(last20[i].close);
    const o = Number.parseFloat(last20[i].open);
    const pc = Number.parseFloat(last20[i - 1].close);
    const v = Number.parseFloat(last20[i].volume);
    if (c > o && c > pc && Number.isFinite(v)) contVols.push(v);
  }
  const ratio = contVols.length > 0 ? mean(contVols) / avgVol : 0;
  let base: number;
  let label: string;
  if (ratio > 1.3) {
    base = 85;
    label = "strong continuation vol";
  } else if (ratio > 1.1) {
    base = 68;
    label = "moderate continuation vol";
  } else if (ratio > 0.9) {
    base = 48;
    label = "neutral vol on cont bars";
  } else {
    base = 25;
    label = "weak continuation vol";
  }
  let bonus = 0;
  if (last20.length >= 20) {
    const pR = last20.slice(0, 10);
    const rR = last20.slice(10);
    const cr = (bars: BinanceKline[], prev: BinanceKline[]): number => {
      let cv = 0;
      let cnt = 0;
      for (let i = 1; i < bars.length; i++) {
        const c2 = Number.parseFloat(bars[i].close);
        const o2 = Number.parseFloat(bars[i].open);
        const v2 = Number.parseFloat(bars[i].volume);
        const pc2 = Number.parseFloat((prev[i - 1] ?? bars[i - 1]).close);
        if (c2 > o2 && c2 > pc2 && Number.isFinite(v2)) {
          cv += v2;
          cnt++;
        }
      }
      return cnt > 0 ? cv / cnt : 0;
    };
    if (cr(rR, pR) > cr(pR, pR) * 1.1) bonus = 15;
  }
  return { score: clamp(base + bonus, 0, 100), reason: label };
}

function computeRecovery1m(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 5) return { score: 0, reason: "No 1m data" };
  const last20 = klines1m.slice(-20);
  let lastDipIdx = -1;
  for (let i = last20.length - 1; i >= 1; i--) {
    const c = Number.parseFloat(last20[i].close);
    const o = Number.parseFloat(last20[i].open);
    const l = Number.parseFloat(last20[i].low);
    const prevL = Number.parseFloat(last20[i - 1].low);
    if (c < o && l < prevL) {
      lastDipIdx = i;
      break;
    }
  }
  if (lastDipIdx === -1)
    return { score: 100, reason: "No dip in last 20 bars" };
  const dipPreClose = Number.parseFloat(last20[lastDipIdx - 1].close);
  const barsAfter = last20.slice(lastDipIdx + 1);
  let rb = -1;
  for (let i = 0; i < barsAfter.length; i++) {
    if (Number.parseFloat(barsAfter[i].close) >= dipPreClose) {
      rb = i + 1;
      break;
    }
  }
  if (rb === -1) return { score: 15, reason: "Dip not yet recovered" };
  if (rb <= 2) return { score: 90, reason: `fast recovery (${rb}b)` };
  if (rb <= 4) return { score: 68, reason: `moderate recovery (${rb}b)` };
  return { score: 35, reason: `slow recovery (${rb}b)` };
}

// ─── HOLD COEFFICIENT (FULL COMPONENT BREAKDOWN) ──────────────────────────────

export interface HoldResult {
  score: number;
  breakdown: HoldBreakdown;
}

const HOLD_WEIGHTS: Array<{ name: string; weight: number }> = [
  { name: "Expansion Health", weight: 0.2 },
  { name: "Orderflow Persistence", weight: 0.2 },
  { name: "Structure Integrity 5m", weight: 0.2 },
  { name: "Pullback Quality", weight: 0.15 },
  { name: "Volume Continuation", weight: 0.15 },
  { name: "Recovery 1m", weight: 0.1 },
];

export function computeHoldFull(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  currentPrice: number,
): HoldResult {
  if (!klines5m.length && !klines1m.length) {
    const components = HOLD_WEIGHTS.map((w) => ({
      name: w.name,
      score: 0,
      weight: w.weight,
      weightedScore: 0,
      reason: "No data",
      status: "not_computed" as const,
    }));
    return {
      score: 0,
      breakdown: {
        components,
        holdCoefficient: 0,
        viabilityLabel: "BREAKING_DOWN",
        shelfNote: "No klines data",
      },
    };
  }

  const raw = [
    computeExpansionHealth(klines5m, klines1m, currentPrice),
    computeOrderflowPersistence(klines1m),
    computeStructureIntegrity5m(klines5m),
    computePullbackQuality(klines5m, klines1m),
    computeVolumeContinuation(klines5m),
    computeRecovery1m(klines1m),
  ];

  const components: HoldComponentScore[] = HOLD_WEIGHTS.map((w, i) => {
    const r = raw[i];
    const isNoData = r.reason.startsWith("No ") || r.reason === "No delta data";
    return {
      name: w.name,
      score: r.score,
      weight: w.weight,
      weightedScore: Math.round(r.score * w.weight * 100) / 100,
      reason: r.reason,
      status: (isNoData && r.score === 0
        ? "not_computed"
        : "computed") as HoldComponentScore["status"],
    };
  });

  const score = clamp(
    Math.round(components.reduce((s, c) => s + c.score * c.weight, 0)),
    0,
    100,
  );

  let viabilityLabel: HoldBreakdown["viabilityLabel"];
  if (score >= 75) viabilityLabel = "STRONG";
  else if (score >= 55) viabilityLabel = "MODERATE";
  else if (score >= 35) viabilityLabel = "WEAK";
  else viabilityLabel = "BREAKING_DOWN";

  const pullbackComp = components.find((c) => c.name === "Pullback Quality");
  const computedList = components.filter((c) => c.status === "computed");
  const weakest =
    computedList.length > 0
      ? computedList.reduce((a, b) => (b.score < a.score ? b : a))
      : null;

  let shelfNote: string;
  if (
    weakest?.name === "Pullback Quality" &&
    (pullbackComp?.score ?? 100) < 40
  ) {
    shelfNote = "Deep pullback — re-accumulation required";
  } else if (weakest?.name === "Pullback Quality") {
    shelfNote = "Shallow shelf forming";
  } else if (score >= 65) {
    shelfNote = "Continuation structure intact";
  } else if (score >= 45) {
    shelfNote = "Re-accumulation in progress";
  } else {
    shelfNote = "Structure weakening — monitor closely";
  }

  return {
    score,
    breakdown: {
      components,
      holdCoefficient: score,
      viabilityLabel,
      shelfNote,
    },
  };
}

// ─── HOLD COEFFICIENT (legacy scalar) ─────────────────────────────────────────

export function computeHoldCoefficient(
  _entryPrice: number,
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
  currentPrice: number,
): number {
  return computeHoldFull(klines5m, klines1m, currentPrice).score;
}

// ─── CONTINUATION COEFFICIENT ─────────────────────────────────────────────────

export function computeContinuationCoefficient(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  snapshot: CanonicalSymbolSnapshot,
): number {
  if (!klines5m.length || !klines1m.length) return 0;
  const cl5 = closes(klines5m);
  const cl1 = closes(klines1m);
  const ma20_5m = computeMA(cl5, 20);
  const last5 = cl5[cl5.length - 1];
  const atr = computeATR(klines5m.slice(-14), 14);
  const entryPrice = snapshot.market.price;

  // Price above entry + 2% ATR (35%)
  const aboveEntry = last5 > entryPrice + 2 * atr ? 100 : 0;

  // HoldCoeff > 65 (25%)
  const holdCoeff = snapshot.scoringTruth.coefficients.hold;
  const holdScore = clamp((holdCoeff / 65) * 100, 0, 100);

  // Successful pullback to MA (20%)
  const recent5 = cl5.slice(-5);
  const dipped = recent5.some((c) => c < ma20_5m * 1.01);
  const recovered = last5 >= ma20_5m;
  const pullbackScore = dipped && recovered ? 100 : dipped ? 40 : 0;

  // RSI < 70 (15%)
  const rsi1m = computeRSI(cl1.slice(-15));
  const rsiScore = rsi1m < 70 ? 100 : rsi1m < 80 ? 50 : 0;

  // Shelf duration (5%)
  const stateAge = snapshot.engineTruth.stateAge ?? 0;
  const shelfScore = clamp(stateAge * 10, 0, 100);

  let score =
    aboveEntry * 0.35 +
    holdScore * 0.25 +
    pullbackScore * 0.2 +
    rsiScore * 0.15 +
    shelfScore * 0.05;

  // Penalties
  if (rsi1m > 80 && last5 <= (cl5[cl5.length - 2] ?? last5)) score -= 30;
  if (!recovered && dipped) score -= 20;

  return clamp(Math.round(score), 0, 100);
}

// ─── EXIT COEFFICIENT (CLUSTER-BASED) ────────────────────────────────────────
// Gate: only compute when state is in post-expansion states (see computeAllCoefficients).
// Cluster rule: ExitCoefficient >= 60 requires 3+ components signaling (score >= 50).
// Single-component spikes cannot push ExitCoefficient to high territory.

// ── Exit Component 1: Bearish Divergence Risk ──────────────────────────────
function exitBearishDivergenceRisk(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
): { score: number; reason: string } {
  if (klines5m.length < 6) return { score: 0, reason: "No 5m data" };

  const last15_5m = klines5m.slice(-15);
  const swingHighs: Array<{
    idx: number;
    high: number;
    vol: number;
    body: number;
  }> = [];

  for (let i = 1; i < last15_5m.length - 1; i++) {
    const prev = Number.parseFloat(last15_5m[i - 1].high);
    const curr = Number.parseFloat(last15_5m[i].high);
    const next = Number.parseFloat(last15_5m[i + 1].high);
    if (curr > prev && curr > next) {
      swingHighs.push({
        idx: i,
        high: curr,
        vol: Number.parseFloat(last15_5m[i].volume),
        body: Math.abs(
          Number.parseFloat(last15_5m[i].close) -
            Number.parseFloat(last15_5m[i].open),
        ),
      });
    }
  }

  let score = 20;
  let reason = "No divergence detected";

  if (swingHighs.length >= 2) {
    const sh1 = swingHighs[swingHighs.length - 2];
    const sh2 = swingHighs[swingHighs.length - 1];
    const priceHigher = sh2.high > sh1.high;
    const volLower = sh2.vol < sh1.vol * 0.85;
    const bodyLower = sh2.body < sh1.body * 0.85;
    if (priceHigher && volLower && bodyLower) {
      score = 85;
      reason = "Full bearish divergence: higher price, lower vol + body";
    } else if (priceHigher && (volLower || bodyLower)) {
      score = 55;
      reason = `Partial divergence: higher price, ${volLower ? "lower vol" : "lower body"}`;
    } else {
      score = 15;
      reason = "No divergence at 5m swing highs";
    }
  }

  if (klines1m.length >= 10 && score < 60) {
    const last10 = klines1m.slice(-10);
    const recentHigh = Math.max(
      ...last10
        .slice(-3)
        .map((k) => Number.parseFloat(k.high))
        .filter(Number.isFinite),
    );
    const priorHigh = Math.max(
      ...last10
        .slice(0, 7)
        .map((k) => Number.parseFloat(k.high))
        .filter(Number.isFinite),
    );
    const avgVol1m = mean(
      last10
        .slice(0, 7)
        .map((k) => Number.parseFloat(k.volume))
        .filter(Number.isFinite),
    );
    const recentVol = mean(
      last10
        .slice(-3)
        .map((k) => Number.parseFloat(k.volume))
        .filter(Number.isFinite),
    );
    if (recentHigh >= priorHigh * 0.998 && recentVol < avgVol1m * 0.75) {
      score = Math.max(score, 45);
      reason = "1m: new high with declining volume";
    }
  }
  return { score: clamp(score, 0, 100), reason };
}

// ── Exit Component 2: Flow Weakening Risk ─────────────────────────────────
function exitFlowWeakeningRisk(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 10) return { score: 0, reason: "No 1m data" };

  const last15 = klines1m.slice(-15);

  const barBuyDelta = (k: BinanceKline): number => {
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const c = Number.parseFloat(k.close);
    const o = Number.parseFloat(k.open);
    const v = Number.parseFloat(k.volume);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(v))
      return 0;
    const range = h - l;
    const bf =
      range > 0
        ? c > o
          ? 0.5 + 0.5 * ((c - l) / range)
          : 0.5 * ((c - l) / range)
        : 0.5;
    return v * bf - v * (1 - bf);
  };

  const recentDeltas = last15.slice(-5).map(barBuyDelta);
  const priorDeltas = last15
    .slice(Math.max(0, last15.length - 10), last15.length - 5)
    .map(barBuyDelta);
  const recentAvg = mean(recentDeltas);
  const priorAvg = mean(priorDeltas);

  let score: number;
  let reason: string;
  if (priorAvg === 0) {
    score = 30;
    reason = "No prior delta baseline";
  } else {
    const changePct = (recentAvg - priorAvg) / Math.abs(priorAvg);
    if (changePct < -0.3) {
      score = clamp(75 + Math.abs(changePct + 0.3) * 50, 75, 100);
      reason = `Strong flow weakening: ${(changePct * 100).toFixed(0)}%`;
    } else if (changePct < -0.1) {
      score = clamp(45 + Math.abs(changePct + 0.1) * 150, 45, 70);
      reason = `Moderate flow weakening: ${(changePct * 100).toFixed(0)}%`;
    } else if (changePct < 0.05) {
      score = 30;
      reason = "Flow relatively flat";
    } else {
      score = 10;
      reason = "Flow improving";
    }
  }
  return { score: clamp(score, 0, 100), reason };
}

// ── Exit Component 3: Failure to Continue ──────────────────────────────────
function exitFailureToContinue(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 6) return { score: 0, reason: "No 5m data" };

  const last15 = klines5m.slice(-15);
  let swingHighPrice = Number.NEGATIVE_INFINITY;
  for (let i = 1; i < last15.length - 1; i++) {
    const prev = Number.parseFloat(last15[i - 1].high);
    const curr = Number.parseFloat(last15[i].high);
    const next = Number.parseFloat(last15[i + 1].high);
    if (curr > prev && curr > next)
      swingHighPrice = Math.max(swingHighPrice, curr);
  }

  if (
    !Number.isFinite(swingHighPrice) ||
    swingHighPrice === Number.NEGATIVE_INFINITY
  ) {
    return { score: 20, reason: "No swing high identifiable" };
  }

  const last3 = last15.slice(-3);
  let failCount = 0;
  for (const k of last3) {
    const c = Number.parseFloat(k.close);
    if (Number.isFinite(c) && c < swingHighPrice) failCount++;
  }

  if (failCount >= 2)
    return { score: 75, reason: `${failCount}/3 bars closed below swing high` };
  if (failCount === 1)
    return { score: 45, reason: "1/3 bars closed below swing high" };
  return { score: 10, reason: "Price broke above swing high cleanly" };
}

// ── Exit Component 4: Trigger Failure 1m ──────────────────────────────────
function exitTriggerFailure1m(klines1m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines1m.length < 5) return { score: 0, reason: "No 1m data" };

  const last10 = klines1m.slice(-10);
  const avgVol = mean(
    last10.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
  );
  if (avgVol === 0) return { score: 20, reason: "Zero volume" };

  let triggerIdx = -1;
  let triggerMidpoint = 0;
  for (let i = last10.length - 4; i >= 0; i--) {
    const k = last10[i];
    const o = Number.parseFloat(k.open);
    const c = Number.parseFloat(k.close);
    const h = Number.parseFloat(k.high);
    const l = Number.parseFloat(k.low);
    const v = Number.parseFloat(k.volume);
    if (!Number.isFinite(o) || !Number.isFinite(v)) continue;
    if (v >= avgVol * 1.4 && c > o) {
      triggerIdx = i;
      triggerMidpoint = (h + l) / 2;
      break;
    }
  }

  if (triggerIdx === -1)
    return { score: 20, reason: "No trigger bar in last 10 bars" };

  const nextBars = last10.slice(triggerIdx + 1, triggerIdx + 4);
  let failedCount = 0;
  for (const k of nextBars) {
    const c = Number.parseFloat(k.close);
    if (Number.isFinite(c) && c < triggerMidpoint) failedCount++;
  }

  if (failedCount >= 2)
    return {
      score: 75,
      reason: `${failedCount} bars closed below trigger midpoint`,
    };
  if (failedCount === 1)
    return { score: 45, reason: "1 bar closed below trigger midpoint" };
  return { score: 10, reason: "Price held above trigger midpoint" };
}

// ── Exit Component 5: Structure Damage 5m ─────────────────────────────────
function exitStructureDamage5m(klines5m: BinanceKline[]): {
  score: number;
  reason: string;
} {
  if (klines5m.length < 6) return { score: 0, reason: "No 5m data" };

  const last20 = klines5m.slice(-20);
  let swingLowPrice: number | null = null;
  for (let i = 0; i < last20.length - 2; i++) {
    const currLow = Number.parseFloat(last20[i].low);
    const nextLow1 = Number.parseFloat(last20[i + 1].low);
    const nextLow2 = Number.parseFloat(last20[i + 2].low);
    if (
      Number.isFinite(currLow) &&
      Number.isFinite(nextLow1) &&
      Number.isFinite(nextLow2) &&
      nextLow1 > currLow &&
      nextLow2 > currLow
    ) {
      swingLowPrice = currLow;
    }
  }

  if (swingLowPrice === null)
    return { score: 15, reason: "No confirmed swing low on 5m" };

  const last3 = last20.slice(-3);
  let belowCount = 0;
  for (const k of last3) {
    const c = Number.parseFloat(k.close);
    if (Number.isFinite(c) && c < swingLowPrice) belowCount++;
  }

  const lastClose = Number.parseFloat(last20[last20.length - 1].close);
  const withinWarning =
    Number.isFinite(lastClose) &&
    lastClose >= swingLowPrice * 0.995 &&
    lastClose <= swingLowPrice * 1.005;

  if (belowCount >= 1)
    return {
      score: clamp(75 + belowCount * 5, 0, 100),
      reason: `Structure damaged: ${belowCount} bar(s) closed below swing low`,
    };
  if (withinWarning)
    return {
      score: 50,
      reason: "Price within 0.5% of swing low — warning zone",
    };
  return { score: 10, reason: "Structure intact — price well above swing low" };
}

// ── Exit Component 6: Blow-Off Risk ──────────────────────────────────────
function exitBlowOffRisk(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  releaseState: string,
): { score: number; reason: string } {
  if (klines5m.length < 5) return { score: 0, reason: "No 5m data" };

  const last20_5m = klines5m.slice(-20);
  const atr5m = computeATR(last20_5m, Math.min(20, last20_5m.length - 1));
  const avgVol5m = mean(
    last20_5m.map((k) => Number.parseFloat(k.volume)).filter(Number.isFinite),
  );
  const last3_5m = last20_5m.slice(-3);

  let parabolicBars = 0;
  let exhaustionSpikeBars = 0;
  for (const k of last3_5m) {
    const barSize = Number.parseFloat(k.high) - Number.parseFloat(k.low);
    const v = Number.parseFloat(k.volume);
    if (atr5m > 0 && barSize > 2 * atr5m) parabolicBars++;
    if (avgVol5m > 0 && v > 2 * avgVol5m) exhaustionSpikeBars++;
  }

  let score: number;
  let reason: string;
  if (parabolicBars >= 1 && exhaustionSpikeBars >= 1) {
    score = 80;
    reason = `Parabolic + volume spike (${parabolicBars} bars)`;
  } else if (parabolicBars >= 1) {
    score = 55;
    reason = `Parabolic bars (${parabolicBars}) — no volume spike`;
  } else if (exhaustionSpikeBars >= 1) {
    score = 48;
    reason = `Volume exhaustion spike (${exhaustionSpikeBars} bars)`;
  } else {
    score = 15;
    reason = "No blow-off signals";
  }

  if (releaseState === "PARABOLIC" || releaseState === "BLOW_OFF_RISK") {
    score = Math.min(100, score + 20);
    reason += ` [state: ${releaseState}]`;
  }

  if (klines1m.length >= 15) {
    const rsi = computeRSI(closes(klines1m).slice(-15));
    if (rsi > 88) {
      score = Math.min(100, score + 10);
      reason += ` + RSI ${rsi.toFixed(0)}`;
    }
  }
  return { score: clamp(score, 0, 100), reason };
}

// ── Exit Component 7: Reliability Risk ───────────────────────────────────
function exitReliabilityRisk(snapshot: CanonicalSymbolSnapshot): {
  score: number;
  reason: string;
} {
  const { dataTruth } = snapshot;
  let score = 0;
  const parts: string[] = [];
  if (dataTruth.isStale) {
    score += 30;
    parts.push("data stale");
  }
  if (dataTruth.klines1mHealth !== "DATA_READY") {
    score += 25;
    parts.push("1m unavailable");
    if (dataTruth.klines1mHealth === "FETCH_FAILED") {
      score += 10;
      parts.push("1m fetch failed");
    }
  }
  if (dataTruth.klines5mHealth !== "DATA_READY") {
    score += 20;
    parts.push("5m unavailable");
  }
  if (dataTruth.tickerHealth !== "DATA_READY") {
    score += 15;
    parts.push("ticker unavailable");
  }
  return {
    score: clamp(score, 0, 100),
    reason:
      parts.length > 0
        ? `Data reliability risk: ${parts.join(", ")}`
        : "Full data health — no reliability risk",
  };
}

// ─── EXIT RESULT TYPE ─────────────────────────────────────────────────────────

export interface ExitResult {
  score: number;
  breakdown: ExitBreakdown;
}

const EXIT_WEIGHTS: Array<{ name: string; weight: number }> = [
  { name: "Bearish Divergence Risk", weight: 0.18 },
  { name: "Flow Weakening Risk", weight: 0.18 },
  { name: "Failure to Continue", weight: 0.15 },
  { name: "Trigger Failure 1m", weight: 0.13 },
  { name: "Structure Damage 5m", weight: 0.15 },
  { name: "Blow-Off Risk", weight: 0.13 },
  { name: "Reliability Risk", weight: 0.08 },
];

export function computeExitFull(
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
  snapshot: CanonicalSymbolSnapshot,
): ExitResult {
  const releaseState = snapshot.engineTruth.releaseState;

  const raw = [
    exitBearishDivergenceRisk(klines5m, klines1m),
    exitFlowWeakeningRisk(klines1m),
    exitFailureToContinue(klines5m),
    exitTriggerFailure1m(klines1m),
    exitStructureDamage5m(klines5m),
    exitBlowOffRisk(klines5m, klines1m, releaseState),
    exitReliabilityRisk(snapshot),
  ];

  const components: ExitComponentScore[] = EXIT_WEIGHTS.map((w, i) => {
    const r = raw[i];
    const isNoData = r.reason === "No data" || r.reason.startsWith("No ");
    const status: ExitComponentScore["status"] =
      isNoData && r.score === 0 ? "not_computed" : "computed";
    return {
      name: w.name,
      score: r.score,
      weight: w.weight,
      weightedScore: Math.round(r.score * w.weight * 100) / 100,
      reason: r.reason,
      status,
      isSignaling: r.score >= 50,
    };
  });

  const rawScore = components.reduce((sum, c) => sum + c.score * c.weight, 0);
  const activatingComponents = components.filter((c) => c.isSignaling).length;
  // Cluster factor: mandatory guard against single-component spikes
  const clusterFactor =
    activatingComponents >= 3 ? 1.0 : activatingComponents / 3.0;
  const exitCoefficient = clamp(Math.round(rawScore * clusterFactor), 0, 100);

  const exhaustionClusterTruth =
    activatingComponents === 0
      ? "No components signaling exit pressure"
      : `${activatingComponents} of 7 components signaling exit pressure`;

  const signaling = components
    .filter((c) => c.isSignaling)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  const exitPressureExplanation =
    signaling.length > 0
      ? signaling.map((c) => `${c.name}: ${c.reason}`).join(" | ")
      : "No exit pressure components active";

  return {
    score: exitCoefficient,
    breakdown: {
      components,
      exitCoefficient,
      rawScore: Math.round(rawScore),
      activeClusterCount: activatingComponents,
      exhaustionClusterTruth,
      exitPressureExplanation,
    },
  };
}

// ─── EXIT COEFFICIENT (scalar — gated wrapper used by computeAllCoefficients) ──

export function computeExitCoefficient(
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
  snapshot: CanonicalSymbolSnapshot,
): number {
  if (!klines1m.length || !klines5m.length) return 0;
  return computeExitFull(klines1m, klines5m, snapshot).score;
}

// ─── BLOW OFF RISK ────────────────────────────────────────────────────────────

export function computeBlowOffRisk(
  klines1m: BinanceKline[],
  snapshot: CanonicalSymbolSnapshot,
): boolean {
  if (!klines1m.length) return false;
  const cl1 = closes(klines1m);
  const vol1 = vols(klines1m);
  const last = cl1[cl1.length - 1];
  const entryPrice = snapshot.market.price;
  const atr = computeATR(klines1m.slice(-14), 14);
  const avgVol = mean(vol1.slice(-20));
  const lastVol = vol1[vol1.length - 1] ?? 0;
  const bb = computeBollingerBands(cl1, 20, 2);
  const rsi = computeRSI(cl1.slice(-15));
  const exitCoeff = snapshot.scoringTruth.coefficients.exit;

  return (
    last > entryPrice + 5 * atr &&
    lastVol > avgVol * 3 &&
    last > bb.upper &&
    exitCoeff > 70 &&
    rsi > 85
  );
}

// ─── INVALIDATION COEFFICIENT ─────────────────────────────────────────────────

export function computeInvalidationCoefficient(
  entryPrice: number,
  klines1m: BinanceKline[],
  klines5m: BinanceKline[],
  snapshot: CanonicalSymbolSnapshot,
): number {
  if (!klines1m.length) return 0;
  const cl1 = closes(klines1m);
  const cl5 = closes(klines5m);
  const vol1 = vols(klines1m);
  const last = cl1[cl1.length - 1];
  const atr = computeATR(klines1m.slice(-14), 14);
  const avgVol = mean(vol1.slice(-20));
  const lastVol = vol1[vol1.length - 1] ?? 0;

  // Support level
  const support = klines5m.length
    ? Math.min(...klines5m.slice(-20).map((k) => Number.parseFloat(k.low)))
    : entryPrice * 0.97;

  let score = 0;

  // Close below entry support (40%)
  if (last < support) score += 40;

  // Lower low below entry (30%)
  const recentLows = klines1m.slice(-5).map((k) => Number.parseFloat(k.low));
  if (Math.min(...recentLows) < entryPrice) score += 30;

  // Break of 20-period MA (20%)
  if (cl1.length >= 20) {
    const ma20 = computeMA(cl1, 20);
    if (last < ma20) score += 20;
  }

  // Close below recent swing low (10%)
  const swingLow = Math.min(...cl5.slice(-10));
  if (last < swingLow) score += 10;

  // Confirmation: volume + deep break
  if (score > 60 && last < entryPrice - 2 * atr && lastVol > avgVol) {
    score = Math.min(100, score + 25);
  }

  // False invalidation suppression — low volume
  if (lastVol < avgVol * 0.5) score = Math.max(0, score - 15);

  void snapshot;

  return clamp(Math.round(score), 0, 100);
}

// ─── FULL COEFFICIENT SET ─────────────────────────────────────────────────────

export interface AllCoefficientsResult {
  coefficientSet: CoefficientSet;
  holdBreakdown: HoldBreakdown | null;
  exitBreakdown: ExitBreakdown | null;
}

export function computeAllCoefficients(
  snapshot: CanonicalSymbolSnapshot,
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker?: BinanceTicker24h,
): AllCoefficientsResult {
  const currentPrice = snapshot.market.price;
  const state = snapshot.engineTruth.releaseState;
  const postEntry = [
    "IGNITION",
    "EXPANSION_ACTIVE",
    "CONTINUATION_BUILD",
    "SECONDARY_IGNITION",
    "PARABOLIC",
    "BLOW_OFF_RISK",
    "EXHAUST_RISK",
    "EXIT_PRESSURE",
    "EXIT_NOW",
  ].includes(state);
  const postIgnition = [
    "EXPANSION_ACTIVE",
    "CONTINUATION_BUILD",
    "SECONDARY_IGNITION",
    "PARABOLIC",
    "BLOW_OFF_RISK",
    "EXHAUST_RISK",
    "EXIT_PRESSURE",
    "EXIT_NOW",
  ].includes(state);

  // Entry is always computed — no gate
  const entry = computeEntryCoefficient(
    klines15m,
    klines5m,
    klines1m,
    ticker,
    snapshot,
  );

  // Hold: gated on postEntry state — uses full component breakdown
  let hold = 0;
  let holdBreakdown: HoldBreakdown | null = null;
  const holdStatus: CoefficientSet["holdStatus"] = postEntry
    ? "computed"
    : "not_computed";
  if (postEntry) {
    const holdResult = computeHoldFull(klines5m, klines1m, currentPrice);
    hold = holdResult.score;
    holdBreakdown = holdResult.breakdown;
  }

  // Continuation: gated on postIgnition state
  const cont = postIgnition
    ? computeContinuationCoefficient(klines5m, klines1m, snapshot)
    : 0;
  const continuationStatus = postIgnition ? "computed" : "not_computed";

  // Exit: gated on postIgnition (= post-expansion) state — cluster-based
  // Before EXPANSION_ACTIVE: status = not_computed, exitBreakdown = null
  let exit = 0;
  let exitBreakdown: ExitBreakdown | null = null;
  const exitStatus: CoefficientSet["exitStatus"] = postIgnition
    ? "computed"
    : "not_computed";
  if (postIgnition) {
    const exitResult = computeExitFull(klines1m, klines5m, snapshot);
    exit = exitResult.score;
    exitBreakdown = exitResult.breakdown;
  }

  // BlowOff: gated on postIgnition state
  const blowOff = postIgnition
    ? computeBlowOffRisk(klines1m, snapshot)
      ? 100
      : 0
    : 0;
  const blowOffRiskStatus = postIgnition ? "computed" : "not_computed";

  return {
    coefficientSet: {
      entry,
      hold,
      continuation: cont,
      exit,
      blowOffRisk: blowOff,
      entryStatus: "computed",
      holdStatus,
      continuationStatus,
      exitStatus,
      blowOffRiskStatus,
    },
    holdBreakdown,
    exitBreakdown,
  };
}

// ─── MACRO-SPECIFIC COEFFICIENT COMPUTATIONS ─────────────────────────────────
// These functions are used ONLY for MACRO_CORE lane symbols (BTC/ETH/BNB/SOL).
// Release candidates (RELEASE_UNIVERSE) MUST NOT call these functions.

/**
 * Macro Permission (0-100):
 * Measures how permissive the macro environment is for release candidates.
 * Based on: trend direction consistency across 15m+5m+1m, volume regime, momentum alignment.
 * Higher = macro is permitting release candidates to ignite.
 */
export function computeMacroPermission(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
): number {
  if (!klines15m.length && !klines5m.length) return 0;

  let score = 0;

  // Trend consistency across timeframes (50%)
  const cl15 = closes(klines15m);
  const cl5 = closes(klines5m);
  const cl1 = closes(klines1m);

  const slope15 = cl15.length >= 10 ? computeSlope(cl15.slice(-10)) : 0;
  const slope5 = cl5.length >= 10 ? computeSlope(cl5.slice(-10)) : 0;
  const slope1 = cl1.length >= 10 ? computeSlope(cl1.slice(-10)) : 0;

  // All three sloping same direction = high permission
  const bullishCount = [slope15, slope5, slope1].filter((s) => s > 0).length;
  const bearishCount = [slope15, slope5, slope1].filter((s) => s < 0).length;

  if (bullishCount === 3) score += 50;
  else if (bullishCount === 2) score += 30;
  else if (bearishCount === 3)
    score += 10; // down market — low permission
  else if (bearishCount === 2) score += 15;
  else score += 20; // mixed

  // Volume regime: above-average volume = higher permission (30%)
  if (ticker && klines15m.length >= 20) {
    const klVols = klines15m
      .slice(-20)
      .map((k) => Number.parseFloat(k.quoteVolume));
    const avgVol = mean(klVols) * 96;
    const vol24h = Number.parseFloat(ticker.quoteVolume);
    if (avgVol > 0) {
      const ratio = vol24h / avgVol;
      score += clamp(ratio * 20, 0, 30);
    }
  } else {
    score += 15; // neutral if data absent
  }

  // RSI alignment: 45-65 RSI range = healthy upward bias (20%)
  if (cl5.length >= 15) {
    const rsi5 = computeRSI(cl5.slice(-15));
    if (rsi5 >= 45 && rsi5 <= 65) score += 20;
    else if (rsi5 >= 35 && rsi5 < 45) score += 12;
    else if (rsi5 > 65 && rsi5 <= 75) score += 14;
    else if (rsi5 > 75)
      score += 5; // overbought = less permissive
    else score += 5; // oversold = low permission
  } else {
    score += 10;
  }

  return clamp(Math.round(score), 0, 100);
}

/**
 * Regime Strength (0-100):
 * Measures the strength/clarity of the current macro regime.
 * Based on: ATR relative to mean, trend slope magnitude, volume consistency.
 * Higher = macro regime is strong and clear (trending vs ranging).
 */
export function computeRegimeStrength(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
): number {
  if (!klines15m.length && !klines5m.length) return 0;

  let score = 0;
  const klines = klines15m.length >= 20 ? klines15m : klines5m;
  const cl = closes(klines);

  // ATR relative to mean price: higher ATR = stronger regime (40%)
  const atr = computeATR(klines.slice(-14), 14);
  const price = cl[cl.length - 1] || 1;
  const atrPct = (atr / price) * 100;
  // 0.5%-2% ATR = moderate/strong regime, >2% = very strong, <0.3% = ranging
  if (atrPct >= 2) score += 40;
  else if (atrPct >= 1) score += 30;
  else if (atrPct >= 0.5) score += 20;
  else score += 5;

  // Trend slope magnitude (30%)
  const slopeMag = Math.abs(computeSlope(cl.slice(-20)));
  score += clamp(slopeMag * 8000, 0, 30);

  // Volume consistency: std dev of volumes (30%)
  if (ticker) {
    const klVols = klines
      .slice(-20)
      .map((k) => Number.parseFloat(k.quoteVolume));
    const avgKlVol = mean(klVols);
    if (avgKlVol > 0) {
      const variance =
        klVols.reduce((s, v) => s + (v - avgKlVol) ** 2, 0) / klVols.length;
      const cv = Math.sqrt(variance) / avgKlVol; // coefficient of variation
      // Lower CV = more consistent volume = stronger regime
      const consistency = clamp(1 - cv, 0, 1);
      score += consistency * 30;
    } else {
      score += 15;
    }
  } else {
    score += 15;
  }

  return clamp(Math.round(score), 0, 100);
}

/**
 * Release Bias (0-100):
 * Measures macro bias toward release (bullish continuation) vs compression.
 * Based on: price position in recent range, momentum direction, close-to-high ratio.
 * Higher = macro is biased toward release conditions.
 */
export function computeReleaseBias(
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
): number {
  if (!klines5m.length) return 0;

  let score = 0;
  const cl5 = closes(klines5m);
  const cl1 = closes(klines1m);

  // Price position in recent range (40%)
  if (klines5m.length >= 20) {
    const recentHigh = Math.max(
      ...klines5m.slice(-20).map((k) => Number.parseFloat(k.high)),
    );
    const recentLow = Math.min(
      ...klines5m.slice(-20).map((k) => Number.parseFloat(k.low)),
    );
    const last = cl5[cl5.length - 1];
    const range = recentHigh - recentLow;
    if (range > 0) {
      const posInRange = (last - recentLow) / range;
      score += posInRange * 40;
    } else {
      score += 20;
    }
  }

  // Momentum direction: close-to-high ratio of recent candles (30%)
  if (klines5m.length >= 5) {
    const recent = klines5m.slice(-5);
    const closeToHighRatios = recent.map((k) => {
      const h = Number.parseFloat(k.high);
      const l = Number.parseFloat(k.low);
      const c = Number.parseFloat(k.close);
      return h > l ? (c - l) / (h - l) : 0.5;
    });
    const avgCTH = mean(closeToHighRatios);
    score += avgCTH * 30;
  } else {
    score += 15;
  }

  // Short-term momentum (30%)
  if (cl1.length >= 15) {
    const rsi1 = computeRSI(cl1.slice(-15));
    // 55-70 RSI = healthy momentum without being overbought
    if (rsi1 >= 55 && rsi1 <= 70) score += 30;
    else if (rsi1 >= 45 && rsi1 < 55) score += 18;
    else if (rsi1 > 70 && rsi1 <= 80) score += 15;
    else if (rsi1 > 80) score += 5;
    else score += 8;
  } else if (ticker) {
    const pctChg = Number.parseFloat(ticker.priceChangePercent);
    if (pctChg > 2) score += 25;
    else if (pctChg > 0) score += 18;
    else if (pctChg > -2) score += 12;
    else score += 5;
  } else {
    score += 15;
  }

  return clamp(Math.round(score), 0, 100);
}

/**
 * Compression Bias (0-100):
 * Measures degree of compression in macro asset (potential energy).
 * Based on: Bollinger band squeeze, ATR compression, range contraction.
 * Higher = more compressed = more potential energy building.
 */
export function computeCompressionBias(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
): number {
  if (!klines15m.length && !klines5m.length) return 0;

  let score = 0;
  const klines = klines15m.length >= 20 ? klines15m : klines5m;
  const cl = closes(klines);

  // Bollinger band squeeze: narrow bands = high compression (50%)
  if (cl.length >= 20) {
    const bb20 = computeBollingerBands(cl, 20, 2);
    const bb10 = computeBollingerBands(cl.slice(-10), 10, 2);
    const mid = bb20.mid || 1;
    const bandWidth20 = ((bb20.upper - bb20.lower) / mid) * 100;
    const bandWidth10 = ((bb10.upper - bb10.lower) / mid) * 100;

    // Compare current band width to historical: lower = more compressed
    // Typical band width 2-5%; <1% = highly compressed
    if (bandWidth10 < 1) score += 50;
    else if (bandWidth10 < 2) score += 38;
    else if (bandWidth10 < 3) score += 25;
    else if (bandWidth10 < 5) score += 12;
    else score += 0;

    // If current (10-period) is narrower than historical (20-period) = compressing
    if (bandWidth10 < bandWidth20 * 0.75) score += 10;
  } else {
    score += 20;
  }

  // ATR compression: current ATR vs historical (30%)
  if (klines.length >= 20) {
    const currentATR = computeATR(klines.slice(-7), 7);
    const baseATR = computeATR(klines.slice(-20, -7), 13);
    if (baseATR > 0) {
      const ratio = currentATR / baseATR;
      if (ratio < 0.5)
        score += 30; // strong compression
      else if (ratio < 0.7) score += 22;
      else if (ratio < 0.85) score += 14;
      else if (ratio < 1.0) score += 6;
      else score += 0; // expanding ATR
    } else {
      score += 15;
    }
  } else {
    score += 15;
  }

  // Range contraction: high/low range of last 5 bars vs prior 10 (20%)
  if (klines.length >= 15) {
    const recentRange =
      Math.max(...klines.slice(-5).map((k) => Number.parseFloat(k.high))) -
      Math.min(...klines.slice(-5).map((k) => Number.parseFloat(k.low)));
    const priorRange =
      Math.max(...klines.slice(-15, -5).map((k) => Number.parseFloat(k.high))) -
      Math.min(...klines.slice(-15, -5).map((k) => Number.parseFloat(k.low)));
    if (priorRange > 0) {
      const rangeRatio = recentRange / priorRange;
      if (rangeRatio < 0.4) score += 20;
      else if (rangeRatio < 0.6) score += 14;
      else if (rangeRatio < 0.8) score += 8;
      else score += 0;
    } else {
      score += 10;
    }
  } else {
    score += 10;
  }

  return clamp(Math.round(score), 0, 100);
}

/**
 * Compute all macro coefficients for a MACRO_CORE symbol.
 * Returns MacroCoefficients — never to be used for RELEASE_UNIVERSE symbols.
 */
export function computeMacroCoefficients(
  klines15m: BinanceKline[],
  klines5m: BinanceKline[],
  klines1m: BinanceKline[],
  ticker: BinanceTicker24h | undefined,
  macroState: MacroState,
): MacroCoefficients {
  const macroPermission = computeMacroPermission(
    klines15m,
    klines5m,
    klines1m,
    ticker,
  );
  const regimeStrength = computeRegimeStrength(klines15m, klines5m, ticker);
  const releaseBias = computeReleaseBias(klines5m, klines1m, ticker);
  const compressionBias = computeCompressionBias(klines15m, klines5m);

  return {
    macroPermission,
    regimeStrength,
    releaseBias,
    compressionBias,
    macroState,
  };
}
