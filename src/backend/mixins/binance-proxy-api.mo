import Types "../types/binance-proxy";
import BinanceLib "../lib/binance-proxy";
import OutCall "mo:caffeineai-http-outcalls/outcall";
import Map "mo:core/Map";


/// Mixin: Binance USDT-M Futures data-broker public API.
///
/// Injected state:
///   exchangeInfoCache  — cached GET /fapi/v1/exchangeInfo response
///   ticker24hrCache    — cached GET /fapi/v1/ticker/24hr response
///   klinesCache        — per-symbol+interval klines cache
///   health             — per-endpoint health counters
///   rateLimit          — rolling weight window
mixin (
  exchangeInfoCache : { var value : ?Types.CachedResponse },
  ticker24hrCache   : { var value : ?Types.CachedResponse },
  klinesCache       : Map.Map<Text, Types.CachedResponse>,
  health            : Map.Map<Text, Types.EndpointHealth>,
  rateLimit         : Types.RateLimitState,
) {

  /// Returns or creates a health record for the given endpoint key.
  func getOrCreateHealth(ep : Text) : Types.EndpointHealth {
    switch (health.get(ep)) {
      case (?h) h;
      case null {
        let h : Types.EndpointHealth = {
          var successCount    = 0;
          var failureCount    = 0;
          var lastSuccessAt   = null;
          var lastFailureAt   = null;
          var lastErrorMessage = null;
        };
        health.add(ep, h);
        h;
      };
    };
  };

  /// Transform callback required by the IC HTTP outcalls API.
  public query func transform(
    input : OutCall.TransformationInput,
  ) : async OutCall.TransformationOutput {
    OutCall.transform(input);
  };

  /// Fetch (or serve from cache) GET /fapi/v1/exchangeInfo.
  /// Returns raw JSON or last-good snapshot with STALE flag and age metadata.
  public func getExchangeInfo() : async Text {
    // Serve fresh cache if available
    if (BinanceLib.isFresh(exchangeInfoCache.value, Types.EXCHANGE_INFO_TTL)) {
      let cached = switch (exchangeInfoCache.value) { case (?c) c; case null Runtime.trap("unreachable") };
      return BinanceLib.freshEnvelope(cached.body);
    };
    // Check rate limit
    if (BinanceLib.isRateLimited(rateLimit, Types.WEIGHT_EXCHANGE_INFO)) {
      switch (exchangeInfoCache.value) {
        case (?stale) return BinanceLib.staleEnvelope(stale);
        case null     return BinanceLib.errorEnvelope("rate limited, no cached data");
      };
    };
    // Fetch from Binance
    let h = getOrCreateHealth(Types.EP_EXCHANGE_INFO);
    BinanceLib.consumeWeight(rateLimit, Types.WEIGHT_EXCHANGE_INFO);
    try {
      let body = await OutCall.httpGetRequest(
        "https://fapi.binance.com/fapi/v1/exchangeInfo",
        [],
        transform,
      );
      let fresh = BinanceLib.makeFresh(body);
      exchangeInfoCache.value := ?fresh;
      BinanceLib.recordSuccess(h);
      BinanceLib.freshEnvelope(body);
    } catch (e) {
      let msg = "fetch error: " # e.message();
      BinanceLib.recordFailure(h, msg);
      switch (exchangeInfoCache.value) {
        case (?stale) BinanceLib.staleEnvelope(stale);
        case null     BinanceLib.errorEnvelope(msg);
      };
    };
  };

  /// Fetch (or serve from cache) GET /fapi/v1/ticker/24hr (all symbols).
  /// Returns raw JSON array or last-good snapshot with STALE flag and age metadata.
  public func get24hrTicker() : async Text {
    if (BinanceLib.isFresh(ticker24hrCache.value, Types.TICKER_24HR_TTL)) {
      let cached = switch (ticker24hrCache.value) { case (?c) c; case null Runtime.trap("unreachable") };
      return BinanceLib.freshEnvelope(cached.body);
    };
    if (BinanceLib.isRateLimited(rateLimit, Types.WEIGHT_TICKER_24HR)) {
      switch (ticker24hrCache.value) {
        case (?stale) return BinanceLib.staleEnvelope(stale);
        case null     return BinanceLib.errorEnvelope("rate limited, no cached data");
      };
    };
    let h = getOrCreateHealth(Types.EP_TICKER_24HR);
    BinanceLib.consumeWeight(rateLimit, Types.WEIGHT_TICKER_24HR);
    try {
      let body = await OutCall.httpGetRequest(
        "https://fapi.binance.com/fapi/v1/ticker/24hr",
        [],
        transform,
      );
      let fresh = BinanceLib.makeFresh(body);
      ticker24hrCache.value := ?fresh;
      BinanceLib.recordSuccess(h);
      BinanceLib.freshEnvelope(body);
    } catch (e) {
      let msg = "fetch error: " # e.message();
      BinanceLib.recordFailure(h, msg);
      switch (ticker24hrCache.value) {
        case (?stale) BinanceLib.staleEnvelope(stale);
        case null     BinanceLib.errorEnvelope(msg);
      };
    };
  };

  /// Fetch (or serve from cache) GET /fapi/v1/klines?symbol=X&interval=Y&limit=Z.
  /// Cache key is "<symbol>:<interval>".
  /// Returns raw JSON array or last-good snapshot with STALE flag and age metadata.
  public func getKlines(symbol : Text, interval : Text, limit : Nat) : async Text {
    let key = BinanceLib.klinesKey(symbol, interval);
    let cached = klinesCache.get(key);
    if (BinanceLib.isFresh(cached, Types.KLINES_TTL)) {
      let c = switch (cached) { case (?v) v; case null Runtime.trap("unreachable") };
      return BinanceLib.freshEnvelope(c.body);
    };
    if (BinanceLib.isRateLimited(rateLimit, Types.WEIGHT_KLINES)) {
      switch (cached) {
        case (?stale) return BinanceLib.staleEnvelope(stale);
        case null     return BinanceLib.errorEnvelope("rate limited, no cached data");
      };
    };
    let h = getOrCreateHealth(Types.EP_KLINES # ":" # symbol);
    BinanceLib.consumeWeight(rateLimit, Types.WEIGHT_KLINES);
    let url = "https://fapi.binance.com/fapi/v1/klines?symbol=" # symbol
      # "&interval=" # interval
      # "&limit=" # limit.toText();
    try {
      let body = await OutCall.httpGetRequest(url, [], transform);
      let fresh = BinanceLib.makeFresh(body);
      klinesCache.add(key, fresh);
      BinanceLib.recordSuccess(h);
      BinanceLib.freshEnvelope(body);
    } catch (e) {
      let msg = "fetch error: " # e.message();
      BinanceLib.recordFailure(h, msg);
      switch (klinesCache.get(key)) {
        case (?stale) BinanceLib.staleEnvelope(stale);
        case null     BinanceLib.errorEnvelope(msg);
      };
    };
  };

  /// Returns a JSON object with per-endpoint health counters, last success/failure
  /// timestamps, last error messages, and current rate-limit budget.
  public func getHealthStatus() : async Text {
    BinanceLib.buildHealthJson(health, rateLimit);
  };
};
