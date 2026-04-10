// ─── D512 LAYER 5: PROMOTION + TIER ASSIGNMENT ───────────────────────────────
// Lightweight promotion scoring for full-universe discovery, tier hysteresis.

import {
  PROMOTION_THRESHOLD,
  TIER_CRITICAL_MIN,
  TIER_HOT_MIN,
  TIER_WARM_MIN,
} from "../lib/constants";
import type {
  BinanceKline,
  BinanceTicker24h,
  CanonicalSymbolSnapshot,
  TierClass,
} from "../types/d512";

// ─── PROMOTION SCORE ──────────────────────────────────────────────────────────
// Lightweight score for full-universe pass. No klines required.

export function computePromotionScore(
  ticker: BinanceTicker24h,
  universeMedianVolume: number,
  klines5m?: BinanceKline[],
): number {
  const quoteVol = Number.parseFloat(ticker.quoteVolume);
  const lastPrice = Number.parseFloat(ticker.lastPrice);
  const changePct = Math.abs(Number.parseFloat(ticker.priceChangePercent));
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);

  // Tradability (20%): volume above median
  const tradScore =
    universeMedianVolume > 0
      ? Math.min(100, (quoteVol / universeMedianVolume) * 50)
      : quoteVol > 5_000_000
        ? 80
        : quoteVol > 1_000_000
          ? 50
          : 20;

  // Volume relative to universe (20%)
  const volScore =
    universeMedianVolume > 0
      ? Math.min(100, (quoteVol / (universeMedianVolume * 2)) * 100)
      : tradScore;

  // Price momentum (20%): change in last 24h — sweet spot 2-8%
  const momentumScore =
    changePct > 8
      ? 30
      : changePct > 4
        ? 90
        : changePct > 2
          ? 80
          : changePct > 0.5
            ? 60
            : 30;

  // Volatility attractiveness (20%): high-low range vs price
  const high = Number.parseFloat(ticker.highPrice);
  const low = Number.parseFloat(ticker.lowPrice);
  const rangeRatio = lastPrice > 0 ? (high - low) / lastPrice : 0;
  const volAtrScore =
    rangeRatio > 0.08
      ? 30
      : rangeRatio > 0.04
        ? 90
        : rangeRatio > 0.02
          ? 70
          : rangeRatio > 0.01
            ? 50
            : 20;

  // Data validity (20%): bid/ask present, price > 0
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : lastPrice;
  const spread = bid > 0 && ask > 0 && mid > 0 ? ((ask - bid) / mid) * 100 : 10;
  const dataScore = lastPrice > 0 && spread < 1 ? 80 : lastPrice > 0 ? 50 : 0;

  // Kline bonus: if klines available, check for compression (bonus 10 pts)
  let klinesBonus = 0;
  if (klines5m && klines5m.length >= 10) {
    const recentClose = Number.parseFloat(klines5m[klines5m.length - 1].close);
    const earlierClose = Number.parseFloat(klines5m[0].close);
    if (recentClose > 0 && earlierClose > 0) {
      const drift = Math.abs((recentClose - earlierClose) / earlierClose);
      if (drift < 0.02) klinesBonus = 10; // tight range = compression bonus
    }
  }

  const raw =
    tradScore * 0.2 +
    volScore * 0.2 +
    momentumScore * 0.2 +
    volAtrScore * 0.2 +
    dataScore * 0.2;

  return Math.min(100, Math.round(raw + klinesBonus));
}

// ─── TIER ASSIGNMENT ──────────────────────────────────────────────────────────

export function assignTier(snapshot: CanonicalSymbolSnapshot): TierClass {
  const uiak = snapshot.scoringTruth.uiak.total;
  const isSelected = false; // caller passes selection flag separately
  void isSelected;
  if (uiak >= TIER_CRITICAL_MIN) return "CRITICAL";
  if (uiak >= TIER_HOT_MIN) return "HOT";
  if (uiak >= TIER_WARM_MIN) return "WARM";
  return "COLD";
}

export function assignTierWithSelection(
  snapshot: CanonicalSymbolSnapshot,
  isSelected: boolean,
): TierClass {
  if (isSelected) return "CRITICAL";
  return assignTier(snapshot);
}

// ─── TIER HYSTERESIS ──────────────────────────────────────────────────────────

// Tracks how many consecutive cycles a symbol has been above/below threshold.
// Promote only after 3 consecutive cycles above; demote after 3 below.

export function promoteTier(
  snapshot: CanonicalSymbolSnapshot,
  previousTier: TierClass,
  cyclesAboveThreshold: number,
): TierClass {
  const candidate = assignTier(snapshot);
  const tierOrder: TierClass[] = ["COLD", "WARM", "HOT", "CRITICAL"];
  const prevIdx = tierOrder.indexOf(previousTier);
  const candIdx = tierOrder.indexOf(candidate);

  // Only promote if candidate is higher tier and has been so for 3+ cycles
  if (candIdx > prevIdx) {
    return cyclesAboveThreshold >= 3 ? candidate : previousTier;
  }
  return candidate;
}

export function demoteTier(
  snapshot: CanonicalSymbolSnapshot,
  previousTier: TierClass,
  cyclesBelowThreshold: number,
): TierClass {
  const candidate = assignTier(snapshot);
  const tierOrder: TierClass[] = ["COLD", "WARM", "HOT", "CRITICAL"];
  const prevIdx = tierOrder.indexOf(previousTier);
  const candIdx = tierOrder.indexOf(candidate);

  // Only demote if candidate is lower tier and has been so for 3+ cycles
  if (candIdx < prevIdx) {
    return cyclesBelowThreshold >= 3 ? candidate : previousTier;
  }
  return candidate;
}

// ─── DEEP ANALYSIS ELIGIBILITY ───────────────────────────────────────────────

export function isEligibleForDeepAnalysis(
  promotionScore: number,
  tier: TierClass,
): boolean {
  return (
    promotionScore > PROMOTION_THRESHOLD ||
    tier === "CRITICAL" ||
    tier === "HOT" ||
    tier === "WARM"
  );
}
