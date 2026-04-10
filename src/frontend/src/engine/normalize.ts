// ─── D512 LAYER 2-3: NORMALIZE + VALIDATE ────────────────────────────────────
// Parse raw Binance responses, classify lanes, assess tradability and data health.

import {
  MACRO_SYMBOLS,
  MAX_BID_ASK_SPREAD_PCT,
  NEW_SYMBOL_AGE_MS,
  STABLECOIN_BASES,
  WRAPPED_EXACT_SYMBOLS,
  WRAPPED_PREFIXES,
} from "../lib/constants";
import type {
  BinanceExchangeSymbol,
  BinanceKline,
  BinanceTicker24h,
  DataHealthClass,
  SymbolLane,
  TFMode,
  TradabilityClass,
} from "../types/d512";

// ─── PARSERS ──────────────────────────────────────────────────────────────────

export function parseExchangeInfo(raw: string): BinanceExchangeSymbol[] {
  try {
    const parsed = JSON.parse(raw) as { symbols?: unknown[] };
    const arr = parsed?.symbols;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (s): s is BinanceExchangeSymbol =>
          typeof s === "object" &&
          s !== null &&
          "symbol" in s &&
          "status" in s &&
          "quoteAsset" in s &&
          "contractType" in s &&
          (s as BinanceExchangeSymbol).status === "TRADING" &&
          (s as BinanceExchangeSymbol).quoteAsset === "USDT" &&
          (s as BinanceExchangeSymbol).contractType === "PERPETUAL",
      )
      .map((s) => ({
        symbol: String(s.symbol),
        status: String(s.status),
        baseAsset: String(s.baseAsset),
        quoteAsset: String(s.quoteAsset),
        contractType: String(s.contractType),
        onboardDate: Number((s as BinanceExchangeSymbol).onboardDate ?? 0),
      }));
  } catch {
    return [];
  }
}

export function parseTicker24h(raw: string): BinanceTicker24h[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const arr = Array.isArray(parsed) ? parsed : [];
    return arr
      .filter(
        (t): t is BinanceTicker24h =>
          typeof t === "object" && t !== null && "symbol" in t,
      )
      .map((t) => ({
        symbol: String(t.symbol),
        priceChangePercent: String(t.priceChangePercent ?? "0"),
        lastPrice: String(t.lastPrice ?? "0"),
        volume: String(t.volume ?? "0"),
        quoteVolume: String(t.quoteVolume ?? "0"),
        bidPrice: String(t.bidPrice ?? "0"),
        askPrice: String(t.askPrice ?? "0"),
        openTime: Number(t.openTime ?? 0),
        closeTime: Number(t.closeTime ?? 0),
        highPrice: String(t.highPrice ?? "0"),
        lowPrice: String(t.lowPrice ?? "0"),
      }));
  } catch {
    return [];
  }
}

export function parseKlines(raw: string): BinanceKline[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((k): k is unknown[] => Array.isArray(k) && k.length >= 9)
      .map((k) => ({
        openTime: Number(k[0]),
        open: String(k[1]),
        high: String(k[2]),
        low: String(k[3]),
        close: String(k[4]),
        volume: String(k[5]),
        closeTime: Number(k[6]),
        quoteVolume: String(k[7]),
        trades: Number(k[8]),
      }));
  } catch {
    return [];
  }
}

// ─── LANE CLASSIFICATION ──────────────────────────────────────────────────────

export function classifyLane(
  symbol: string,
  macroSymbols: readonly string[],
): SymbolLane {
  if ((macroSymbols as string[]).includes(symbol)) return "MACRO_CORE";
  return "RELEASE_UNIVERSE";
}

// ─── TRADABILITY ASSESSMENT ───────────────────────────────────────────────────

export function assessTradability(
  ticker: BinanceTicker24h,
  exchangeSymbol?: BinanceExchangeSymbol,
): TradabilityClass {
  const base = exchangeSymbol?.baseAsset ?? ticker.symbol.replace("USDT", "");

  // Filter stablecoins
  if ((STABLECOIN_BASES as readonly string[]).includes(base)) return "INVALID";

  // Filter wrapped tokens — check exact known wrapped symbols first
  const sym = `${base.toUpperCase()}USDT`;
  if ((WRAPPED_EXACT_SYMBOLS as readonly string[]).includes(sym))
    return "INVALID";

  // Also check prefix patterns (currently empty — forwards-compatible only)
  for (const pfx of WRAPPED_PREFIXES as readonly string[]) {
    if (base.startsWith(pfx) && base.length > pfx.length) {
      if (base.endsWith("BTC") || base.endsWith("ETH")) return "INVALID";
    }
  }

  const quoteVolume = Number.parseFloat(ticker.quoteVolume);
  const bid = Number.parseFloat(ticker.bidPrice);
  const ask = Number.parseFloat(ticker.askPrice);
  const last = Number.parseFloat(ticker.lastPrice);

  if (!Number.isFinite(quoteVolume) || !Number.isFinite(last) || last <= 0) {
    return "INVALID";
  }

  // Spread check — use last as denominator when bid/ask are zero
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : last;
  const spreadPct =
    bid > 0 && ask > 0 && mid > 0 ? ((ask - bid) / mid) * 100 : 0;
  if (spreadPct > MAX_BID_ASK_SPREAD_PCT && spreadPct > 0) return "INVALID";

  if (quoteVolume >= 10_000_000) return "TRADABLE";
  if (quoteVolume >= 500_000) return "TRADABLE";
  if (quoteVolume >= 100_000) return "THIN";
  return "ILLIQUID";
}

// ─── DATA HEALTH ASSESSMENT ───────────────────────────────────────────────────

export function assessDataHealth(
  fetchedAt: number | null,
  fetchFailCount: number,
): DataHealthClass {
  if (fetchedAt === null) return "NO_DATA";
  if (fetchFailCount > 3) return "FETCH_FAILED";

  const ageMs = Date.now() - fetchedAt;
  if (ageMs > 300_000) return "FETCH_FAILED";
  if (ageMs > 60_000) return "DATA_STALE";
  if (ageMs > 15_000) return "PARTIAL";
  return "DATA_READY";
}

// ─── TF MODE ASSESSMENT ───────────────────────────────────────────────────────

export function assessTFMode(
  _symbol: string,
  klinesByTF: Record<string, BinanceKline[]>,
  onboardDate?: number,
): TFMode {
  const k15m = klinesByTF["15m"];
  if (k15m && k15m.length >= 20) return "MATURE";
  // Also check listing age
  if (onboardDate && Date.now() - onboardDate < NEW_SYMBOL_AGE_MS) {
    return "EARLY_LISTING";
  }
  return "EARLY_LISTING";
}

// ─── KLINE COMPLETENESS VALIDATION ───────────────────────────────────────────

export interface KlineValidation {
  valid: boolean;
  incomplete: boolean;
  reason?: string;
}

export function validateKlineCompleteness(
  klines: BinanceKline[],
  interval: string,
): KlineValidation {
  if (!klines.length) {
    return { valid: false, incomplete: false, reason: "No klines available" };
  }
  if (klines.length < 10) {
    return {
      valid: false,
      incomplete: true,
      reason: `Only ${klines.length} bars`,
    };
  }

  const intervalMs = parseIntervalMs(interval);
  if (intervalMs === 0) {
    return { valid: true, incomplete: false };
  }

  // Check for gaps (allow up to 2 missing bars)
  let gapCount = 0;
  for (let i = 1; i < klines.length; i++) {
    const expected = klines[i - 1].openTime + intervalMs;
    if (klines[i].openTime > expected + intervalMs) {
      gapCount++;
      if (gapCount > 2) {
        return {
          valid: false,
          incomplete: true,
          reason: "Gaps detected in kline sequence",
        };
      }
    }
  }

  // Check if last bar is complete (closeTime < now)
  const lastBar = klines[klines.length - 1];
  const now = Date.now();
  if (lastBar.closeTime > now + 5_000) {
    return {
      valid: true,
      incomplete: true,
      reason: "Last bar not yet closed",
    };
  }

  return { valid: true, incomplete: false };
}

function parseIntervalMs(interval: string): number {
  const map: Record<string, number> = {
    "1m": 60_000,
    "3m": 180_000,
    "5m": 300_000,
    "15m": 900_000,
    "30m": 1_800_000,
    "1h": 3_600_000,
    "4h": 14_400_000,
    "1d": 86_400_000,
  };
  return map[interval] ?? 0;
}

// ─── SYMBOL UNIVERSE FILTERS ─────────────────────────────────────────────────

export function isNewSymbol(onboardDate: number): boolean {
  return Date.now() - onboardDate < NEW_SYMBOL_AGE_MS;
}

export function isMacroSymbol(symbol: string): boolean {
  return (MACRO_SYMBOLS as readonly string[]).includes(symbol);
}
