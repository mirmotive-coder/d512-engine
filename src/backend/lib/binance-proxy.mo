import Types "../types/binance-proxy";
import Map "mo:core/Map";
import Time "mo:core/Time";

module {

  // ─── Rate limit helpers ──────────────────────────────────────────────────

  /// Returns true if adding `weight` would exceed the per-minute budget.
  public func isRateLimited(rl : Types.RateLimitState, weight : Nat) : Bool {
    let now = Time.now();
    // Reset window if expired
    if (now - rl.windowStartAt >= Types.RATE_LIMIT_WINDOW) {
      false // Window expired — not rate-limited
    } else {
      rl.usedWeight + weight > Types.RATE_LIMIT_MAX
    };
  };

  /// Consumes `weight` from the window, resetting the window when expired.
  public func consumeWeight(rl : Types.RateLimitState, weight : Nat) : () {
    let now = Time.now();
    if (now - rl.windowStartAt >= Types.RATE_LIMIT_WINDOW) {
      rl.windowStartAt := now;
      rl.usedWeight := weight;
    } else {
      rl.usedWeight := rl.usedWeight + weight;
    };
  };

  // ─── Cache helpers ───────────────────────────────────────────────────────

  /// Returns true if `cached` is still fresh (within `ttlNs` nanoseconds).
  public func isFresh(cached : ?Types.CachedResponse, ttlNs : Int) : Bool {
    switch cached {
      case null false;
      case (?c) {
        let age = Time.now() - c.fetchedAt;
        age < ttlNs and not c.stale;
      };
    };
  };

  /// Wraps a raw Binance JSON body into a CachedResponse marked as fresh.
  public func makeFresh(body : Text) : Types.CachedResponse {
    { body; fetchedAt = Time.now(); stale = false };
  };

  /// Marks an existing cached response as stale (preserves body).
  public func markStale(cached : Types.CachedResponse) : Types.CachedResponse {
    { cached with stale = true };
  };

  // ─── Response helpers ────────────────────────────────────────────────────

  /// Wraps a fresh JSON body in a response envelope (no stale flag).
  public func freshEnvelope(body : Text) : Text {
    "{\"status\":\"ok\",\"stale\":false,\"data\":" # body # "}";
  };

  /// Wraps a stale cached response with metadata indicating age and STALE flag.
  public func staleEnvelope(cached : Types.CachedResponse) : Text {
    let ageNs  = Time.now() - cached.fetchedAt;
    let ageMs  = ageNs / 1_000_000;
    "{\"status\":\"ok\",\"stale\":true,\"ageMs\":" # ageMs.toText() # ",\"data\":" # cached.body # "}";
  };

  /// Returns a JSON error envelope when no data is available at all.
  public func errorEnvelope(message : Text) : Text {
    "{\"status\":\"error\",\"stale\":null,\"message\":\"" # message # "\"}";
  };

  // ─── Health helpers ──────────────────────────────────────────────────────

  /// Records a successful fetch for the given endpoint health record.
  public func recordSuccess(h : Types.EndpointHealth) : () {
    h.successCount      := h.successCount + 1;
    h.lastSuccessAt     := ?Time.now();
    h.lastErrorMessage  := null;
  };

  /// Records a failed fetch with an error message.
  public func recordFailure(h : Types.EndpointHealth, err : Text) : () {
    h.failureCount     := h.failureCount + 1;
    h.lastFailureAt    := ?Time.now();
    h.lastErrorMessage := ?err;
  };

  /// Builds a JSON health payload from all endpoint health records + rate-limit state.
  public func buildHealthJson(
    health : Map.Map<Text, Types.EndpointHealth>,
    rl     : Types.RateLimitState,
  ) : Text {
    var parts = "";
    for ((ep, h) in health.entries()) {
      let lastOk  = switch (h.lastSuccessAt) { case null "null"; case (?t) t.toText() };
      let lastErr = switch (h.lastFailureAt) { case null "null"; case (?t) t.toText() };
      let lastMsg = switch (h.lastErrorMessage) { case null "null"; case (?m) "\"" # m # "\"" };
      let entry = "\"" # ep # "\":{\"successCount\":" # h.successCount.toText()
        # ",\"failureCount\":" # h.failureCount.toText()
        # ",\"lastSuccessAt\":"  # lastOk
        # ",\"lastFailureAt\":"  # lastErr
        # ",\"lastErrorMessage\":" # lastMsg
        # "}";
      if (parts == "") { parts := entry } else { parts := parts # "," # entry };
    };
    let rlJson = "{\"usedWeight\":" # rl.usedWeight.toText()
      # ",\"maxWeight\":"     # Types.RATE_LIMIT_MAX.toText()
      # ",\"windowStartAt\":" # rl.windowStartAt.toText()
      # "}";
    "{\"endpoints\":{" # parts # "},\"rateLimit\":" # rlJson # "}";
  };

  // ─── Kline cache key ─────────────────────────────────────────────────────

  /// Computes a deterministic Map key for a klines entry: "<symbol>:<interval>".
  public func klinesKey(symbol : Text, interval : Text) : Text {
    symbol # ":" # interval;
  };
};
