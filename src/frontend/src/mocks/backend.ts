import type { backendInterface } from "../backend";

// Mock Binance exchange info with a handful of USDT perpetuals
const mockExchangeInfo = JSON.stringify({
  symbols: [
    { symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "ETHUSDT", status: "TRADING", baseAsset: "ETH", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "BNBUSDT", status: "TRADING", baseAsset: "BNB", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "SOLUSDT", status: "TRADING", baseAsset: "SOL", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "LINKUSDT", status: "TRADING", baseAsset: "LINK", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "AVAXUSDT", status: "TRADING", baseAsset: "AVAX", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "DOTUSDT", status: "TRADING", baseAsset: "DOT", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "MATICUSDT", status: "TRADING", baseAsset: "MATIC", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "ATOMUSDT", status: "TRADING", baseAsset: "ATOM", quoteAsset: "USDT", contractType: "PERPETUAL" },
    { symbol: "NEARUSDT", status: "TRADING", baseAsset: "NEAR", quoteAsset: "USDT", contractType: "PERPETUAL" },
  ]
});

// Mock 24hr ticker data
const mockTicker = JSON.stringify([
  { symbol: "BTCUSDT", lastPrice: "67432.10", priceChangePercent: "2.34", volume: "98234.5", quoteVolume: "6623451234" },
  { symbol: "ETHUSDT", lastPrice: "3512.45", priceChangePercent: "1.87", volume: "234567.8", quoteVolume: "823456789" },
  { symbol: "BNBUSDT", lastPrice: "612.30", priceChangePercent: "-0.45", volume: "45678.2", quoteVolume: "27965432" },
  { symbol: "SOLUSDT", lastPrice: "178.92", priceChangePercent: "4.12", volume: "567890.1", quoteVolume: "101654321" },
  { symbol: "LINKUSDT", lastPrice: "14.87", priceChangePercent: "6.23", volume: "1234567.0", quoteVolume: "18365432" },
  { symbol: "AVAXUSDT", lastPrice: "38.54", priceChangePercent: "3.78", volume: "345678.9", quoteVolume: "13312345" },
  { symbol: "DOTUSDT", lastPrice: "7.92", priceChangePercent: "-1.23", volume: "678901.2", quoteVolume: "5378901" },
  { symbol: "MATICUSDT", lastPrice: "0.8834", priceChangePercent: "2.56", volume: "4567890.3", quoteVolume: "4034567" },
  { symbol: "ATOMUSDT", lastPrice: "9.23", priceChangePercent: "5.11", volume: "890123.4", quoteVolume: "8213456" },
  { symbol: "NEARUSDT", lastPrice: "6.47", priceChangePercent: "7.89", volume: "2345678.5", quoteVolume: "15178901" },
]);

// Mock klines (OHLCV candles) - returns array of arrays
const mockKlines = JSON.stringify([
  [1712134800000, "67100.00", "67500.00", "66900.00", "67432.10", "12345.6", 1712138400000, "829345678", 4567, "6789.0", "455432100", "0"],
  [1712138400000, "67432.10", "67800.00", "67200.00", "67650.00", "11234.5", 1712142000000, "759234567", 4123, "6123.0", "413245678", "0"],
  [1712142000000, "67650.00", "68100.00", "67500.00", "67980.00", "13456.7", 1712145600000, "912345678", 5234, "7234.0", "490234567", "0"],
]);

const mockHealth = JSON.stringify({
  status: "healthy",
  endpoints: {
    exchangeInfo: { status: "ok", lastFetch: Date.now(), weight: 40 },
    ticker24hr: { status: "ok", lastFetch: Date.now(), weight: 40 },
    klines: { status: "ok", lastFetch: Date.now(), weight: 5 },
  },
  rateLimit: { usedWeight: 85, windowResetAt: Date.now() + 45000 }
});

export const mockBackend: backendInterface = {
  getExchangeInfo: async () => mockExchangeInfo,
  get24hrTicker: async () => mockTicker,
  getKlines: async (_symbol: string, _interval: string, _limit: bigint) => mockKlines,
  getHealthStatus: async () => mockHealth,
  transform: async (input) => ({
    status: BigInt(200),
    body: input.response.body,
    headers: input.response.headers,
  }),
};
