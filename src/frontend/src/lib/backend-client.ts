// ─── D512 DIRECT BINANCE CLIENT ──────────────────────────────────────────────
// All Binance API calls made directly from the browser.
// NO backend actor. NO Motoko canister. NO IC calls.
// Base: https://fapi.binance.com (USDT-M Futures public API, no auth required)

import type {
  BinanceExchangeSymbol,
  BinanceKline,
  BinanceTicker24h,
} from "../types/d512";

const BINANCE_BASE = "https://fapi.binance.com";

// ─── SNAPSHOT CACHE ──────────────────────────────────────────────────────────

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
  isStale: boolean;
}

// ─── MARKET CACHE ─────────────────────────────────────────────────────────────
// Four strictly independent klines caches — one per interval.
// Spec requirement: 1m, 5m, 15m, and ticker caches are NEVER shared.
// Never zero-fill on fetch gap — preserve last valid snapshot per symbol.

const cache: {
  exchangeInfo: CacheEntry<BinanceExchangeSymbol[]> | null;
  ticker24h: CacheEntry<BinanceTicker24h[]> | null;
  klines1m: Map<string, CacheEntry<BinanceKline[]>>;
  klines5m: Map<string, CacheEntry<BinanceKline[]>>;
  klines15m: Map<string, CacheEntry<BinanceKline[]>>;
  // Fallback for any other interval
  klinesOther: Map<string, CacheEntry<BinanceKline[]>>;
} = {
  exchangeInfo: null,
  ticker24h: null,
  klines1m: new Map(),
  klines5m: new Map(),
  klines15m: new Map(),
  klinesOther: new Map(),
};

function getKlinesMap(
  interval: string,
): Map<string, CacheEntry<BinanceKline[]>> {
  if (interval === "1m") return cache.klines1m;
  if (interval === "5m") return cache.klines5m;
  if (interval === "15m") return cache.klines15m;
  return cache.klinesOther;
}

// ─── EXCHANGE INFO ────────────────────────────────────────────────────────────

export interface ExchangeInfoResult {
  symbols: BinanceExchangeSymbol[];
  fetchedAt: number;
  isStale: boolean;
  error: string | null;
}

// Raw shape returned by Binance /fapi/v1/exchangeInfo
interface BinanceRawSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  contractType: string;
  onboardDate: number;
}

interface BinanceExchangeInfoResponse {
  symbols: BinanceRawSymbol[];
}

export async function fetchExchangeInfo(): Promise<ExchangeInfoResult> {
  const now = Date.now();

  try {
    const res = await fetch(`${BINANCE_BASE}/fapi/v1/exchangeInfo`);

    if (!res.ok) {
      const stale = cache.exchangeInfo;
      const errMsg = `Binance API error: ${res.status} ${res.statusText}`;
      if (stale) {
        cache.exchangeInfo = { ...stale, isStale: true };
        return {
          symbols: stale.data,
          fetchedAt: stale.fetchedAt,
          isStale: true,
          error: errMsg,
        };
      }
      return { symbols: [], fetchedAt: now, isStale: false, error: errMsg };
    }

    const json = (await res.json()) as BinanceExchangeInfoResponse;
    const fetchedAt = now;

    // Filter: PERPETUAL + USDT + TRADING only
    const symbols: BinanceExchangeSymbol[] = (json.symbols ?? [])
      .filter(
        (s) =>
          s.contractType === "PERPETUAL" &&
          s.quoteAsset === "USDT" &&
          s.status === "TRADING",
      )
      .map((s) => ({
        symbol: s.symbol,
        status: s.status,
        baseAsset: s.baseAsset,
        quoteAsset: s.quoteAsset,
        contractType: s.contractType,
        onboardDate: s.onboardDate ?? 0,
      }));

    cache.exchangeInfo = { data: symbols, fetchedAt, isStale: false };

    return { symbols, fetchedAt, isStale: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown fetch error";
    const stale = cache.exchangeInfo;
    if (stale) {
      cache.exchangeInfo = { ...stale, isStale: true };
      return {
        symbols: stale.data,
        fetchedAt: stale.fetchedAt,
        isStale: true,
        error: msg,
      };
    }
    return { symbols: [], fetchedAt: now, isStale: false, error: msg };
  }
}

// ─── 24HR TICKER ─────────────────────────────────────────────────────────────

export interface Ticker24hResult {
  tickers: BinanceTicker24h[];
  fetchedAt: number;
  isStale: boolean;
  error: string | null;
}

// Raw shape returned by Binance /fapi/v1/ticker/24hr
interface BinanceRawTicker {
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

export async function fetch24hrTicker(): Promise<Ticker24hResult> {
  const now = Date.now();

  try {
    const res = await fetch(`${BINANCE_BASE}/fapi/v1/ticker/24hr`);

    if (!res.ok) {
      const stale = cache.ticker24h;
      const errMsg = `Binance API error: ${res.status} ${res.statusText}`;
      if (stale) {
        cache.ticker24h = { ...stale, isStale: true };
        return {
          tickers: stale.data,
          fetchedAt: stale.fetchedAt,
          isStale: true,
          error: errMsg,
        };
      }
      return { tickers: [], fetchedAt: now, isStale: false, error: errMsg };
    }

    const json = (await res.json()) as BinanceRawTicker[];
    const fetchedAt = now;

    const tickers: BinanceTicker24h[] = (Array.isArray(json) ? json : []).map(
      (t) => ({
        symbol: t.symbol,
        priceChangePercent: t.priceChangePercent,
        lastPrice: t.lastPrice,
        volume: t.volume,
        quoteVolume: t.quoteVolume,
        bidPrice: t.bidPrice ?? "0",
        askPrice: t.askPrice ?? "0",
        openTime: t.openTime,
        closeTime: t.closeTime,
        highPrice: t.highPrice,
        lowPrice: t.lowPrice,
      }),
    );

    cache.ticker24h = { data: tickers, fetchedAt, isStale: false };

    return { tickers, fetchedAt, isStale: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown fetch error";
    const stale = cache.ticker24h;
    if (stale) {
      cache.ticker24h = { ...stale, isStale: true };
      return {
        tickers: stale.data,
        fetchedAt: stale.fetchedAt,
        isStale: true,
        error: msg,
      };
    }
    return { tickers: [], fetchedAt: now, isStale: false, error: msg };
  }
}

// ─── KLINES ──────────────────────────────────────────────────────────────────

export interface KlinesResult {
  symbol: string;
  interval: string;
  klines: BinanceKline[];
  fetchedAt: number;
  isStale: boolean;
  error: string | null;
}

// Binance klines are returned as arrays:
// [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, ...]
type BinanceRawKline = [
  number, // 0: openTime
  string, // 1: open
  string, // 2: high
  string, // 3: low
  string, // 4: close
  string, // 5: volume
  number, // 6: closeTime
  string, // 7: quoteVolume
  number, // 8: trades
  ...unknown[],
];

export async function fetchKlines(
  symbol: string,
  interval: string,
  limit: number,
): Promise<KlinesResult> {
  const now = Date.now();
  const klinesMap = getKlinesMap(interval);

  try {
    const url = `${BINANCE_BASE}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const res = await fetch(url);

    if (!res.ok) {
      const cached = klinesMap.get(symbol);
      const errMsg = `Binance API error: ${res.status} ${res.statusText}`;
      if (cached) {
        klinesMap.set(symbol, { ...cached, isStale: true });
        return {
          symbol,
          interval,
          klines: cached.data,
          fetchedAt: cached.fetchedAt,
          isStale: true,
          error: errMsg,
        };
      }
      return {
        symbol,
        interval,
        klines: [],
        fetchedAt: now,
        isStale: false,
        error: errMsg,
      };
    }

    const json = (await res.json()) as BinanceRawKline[];
    const fetchedAt = now;

    const klines: BinanceKline[] = (Array.isArray(json) ? json : []).map(
      (k) => ({
        openTime: k[0],
        open: k[1],
        high: k[2],
        low: k[3],
        close: k[4],
        volume: k[5],
        closeTime: k[6],
        quoteVolume: k[7],
        trades: k[8],
      }),
    );

    klinesMap.set(symbol, { data: klines, fetchedAt, isStale: false });

    return { symbol, interval, klines, fetchedAt, isStale: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown fetch error";
    const cached = klinesMap.get(symbol);
    if (cached) {
      klinesMap.set(symbol, { ...cached, isStale: true });
      return {
        symbol,
        interval,
        klines: cached.data,
        fetchedAt: cached.fetchedAt,
        isStale: true,
        error: msg,
      };
    }
    return {
      symbol,
      interval,
      klines: [],
      fetchedAt: now,
      isStale: false,
      error: msg,
    };
  }
}

// ─── CACHE ACCESSORS ─────────────────────────────────────────────────────────

export function getCachedExchangeInfo(): CacheEntry<
  BinanceExchangeSymbol[]
> | null {
  return cache.exchangeInfo;
}

export function getCachedTicker24h(): CacheEntry<BinanceTicker24h[]> | null {
  return cache.ticker24h;
}

export function getCachedKlines(
  symbol: string,
  interval: string,
): CacheEntry<BinanceKline[]> | null {
  return getKlinesMap(interval).get(symbol) ?? null;
}
