// ─── D512 CONSTANTS ──────────────────────────────────────────────────────────

export const MACRO_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "BNBUSDT",
  "SOLUSDT",
] as const;

// ─── POLLING INTERVALS (ms) ───────────────────────────────────────────────────

export const POLLING_STAGE1_INTERVAL_MS = 5 * 60 * 1000; // 5 min — exchangeInfo
export const POLLING_STAGE2_INTERVAL_MS = 5 * 1000; // 5s — 24hr ticker batch
export const POLLING_STAGE3_INTERVAL_MS = 5 * 1000; // 5s — klines for CRITICAL/HOT/WARM
export const POLLING_RETRY_DELAY_MS = 3 * 1000; // 3s on failure
export const POLLING_MAX_RETRIES = 3;

// ─── TIER THRESHOLDS (UIAK score) ─────────────────────────────────────────────

export const TIER_CRITICAL_MIN = 80; // UIAK >= 80 → CRITICAL
export const TIER_HOT_MIN = 60; // UIAK >= 60 → HOT
export const TIER_WARM_MIN = 40; // UIAK >= 40 → WARM
// UIAK < 40 → COLD

// ─── TRADABILITY THRESHOLDS ───────────────────────────────────────────────────

export const MIN_VOLUME_24H_USDT = 1_000_000; // $1M min daily volume
export const MIN_QUOTE_VOLUME_24H = 500_000; // $500K min quote volume
export const MAX_BID_ASK_SPREAD_PCT = 0.5; // max 0.5% spread
export const MIN_PRICE_USDT = 0.00001; // filter dust tokens

// ─── EXITABILITY THRESHOLDS ──────────────────────────────────────────────────

export const MIN_EXITABILITY_SCORE = 40; // disqualify if below
export const EXITABILITY_VOLUME_WEIGHT = 0.4;
export const EXITABILITY_SPREAD_WEIGHT = 0.3;
export const EXITABILITY_DEPTH_WEIGHT = 0.3;

// ─── UIAK WEIGHT CONSTANTS ────────────────────────────────────────────────────
// Total must sum to 100

export const UIAK_WEIGHTS = {
  tradability: 20,
  asymmetry: 20,
  accumulation: 15,
  compression: 15,
  triggerProximity: 15,
  moveWorth: 10,
  dataValidity: 5,
} as const;

export const UIAK_BAND_STRONG = 70; // >= 70
export const UIAK_BAND_MODERATE = 50; // >= 50
export const UIAK_BAND_WEAK = 30; // >= 30
// < 30 → DISQUALIFIED

// ─── SCORE BANDS ─────────────────────────────────────────────────────────────

export const PROMOTION_THRESHOLD = 35; // lightweight score to enter deep analysis
export const TOP5_MIN_UIAK = 45; // minimum UIAK to appear in Top 5

// ─── STABILIZATION SETTINGS ──────────────────────────────────────────────────

export const STABILIZATION_WINDOW_MS = 30 * 1000; // 30s window before rank lock
export const STABILIZATION_MIN_CYCLES = 2; // reduced from 3 → 2 for faster entry
export const TOP5_COUNT = 5;

// ─── ADAPTIVE THRESHOLD SETTINGS ─────────────────────────────────────────────
// When no symbol passes TOP5_MIN_UIAK after ADAPTIVE_CYCLES_THRESHOLD cycles,
// the engine enters "adaptive mode" and lowers the effective threshold.

export const ADAPTIVE_CYCLES_THRESHOLD = 8; // cycles with 0 candidates before adaptive mode
export const ADAPTIVE_MIN_UIAK = 25; // fallback threshold in adaptive mode

// ─── KLINES SETTINGS ─────────────────────────────────────────────────────────

export const KLINES_LIMIT = 100; // candles per fetch
export const KLINES_15M_INTERVAL = "15m";
export const KLINES_5M_INTERVAL = "5m";
export const KLINES_1M_INTERVAL = "1m";

// ─── SPARKLINE ────────────────────────────────────────────────────────────────

export const SPARKLINE_LENGTH = 20; // number of closes in sparkline

// ─── NEW SYMBOL THRESHOLD ─────────────────────────────────────────────────────

export const NEW_SYMBOL_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// ─── STABLECOIN PATTERNS ─────────────────────────────────────────────────────

export const STABLECOIN_BASES = [
  "USDC",
  "BUSD",
  "DAI",
  "TUSD",
  "FDUSD",
  "USDP",
  "GUSD",
  "FRAX",
  "LUSD",
  "USDD",
  "SUSD",
  "USTC",
  "ALUSD",
] as const;

// WRAPPED_PREFIXES must be specific enough to NOT exclude valid release candidates.
// "W" alone would exclude WORLD, WING, etc. — unacceptable.
// Only include prefixes that, when combined with length > prefix.length check,
// uniquely identify synthetic/wrapped tokens.
// These are intentionally left empty — wrapped-token exclusion is done via
// explicit WRAPPED_EXACT set below.
export const WRAPPED_PREFIXES = [] as const;

// Explicit wrapped-token exclusion list — full symbol names only.
// Add known wrapped/synthetic USDT perpetuals here to exclude them from the release universe.
export const WRAPPED_EXACT_SYMBOLS = [
  "WBTCUSDT",
  "WETHUSDT",
  "WBNBUSDT",
] as const;

// ─── DIAGNOSTICS SETTINGS ─────────────────────────────────────────────────────

export const MAX_HOT_PATH_TRACES = 50;
export const MAX_ENGINE_EVENTS = 200;
export const MAX_ERROR_LOG = 100;
export const STALE_THRESHOLD_MS = 60 * 1000; // 60s = stale ticker
