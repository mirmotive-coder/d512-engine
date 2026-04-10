import Types "types/binance-proxy";
import BinanceProxyApi "mixins/binance-proxy-api";
import Map "mo:core/Map";

actor {
  // ─── Exchange info cache ─────────────────────────────────────────────────
  let exchangeInfoCacheHolder = { var value : ?Types.CachedResponse = null };

  // ─── 24hr ticker cache ───────────────────────────────────────────────────
  let ticker24hrCacheHolder = { var value : ?Types.CachedResponse = null };

  // ─── Per-symbol/interval klines cache ────────────────────────────────────
  let klinesCache = Map.empty<Text, Types.CachedResponse>();

  // ─── Per-endpoint health records ─────────────────────────────────────────
  let health = Map.empty<Text, Types.EndpointHealth>();

  // ─── Rate-limit window state ──────────────────────────────────────────────
  let rateLimit : Types.RateLimitState = {
    var usedWeight   = 0;
    var windowStartAt = 0;
  };

  include BinanceProxyApi(
    exchangeInfoCacheHolder,
    ticker24hrCacheHolder,
    klinesCache,
    health,
    rateLimit,
  );
};
