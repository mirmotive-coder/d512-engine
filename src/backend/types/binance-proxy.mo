module {

  /// Snapshot of a cached Binance API response.
  public type CachedResponse = {
    body : Text;
    fetchedAt : Int; // nanoseconds since epoch (Time.now())
    stale : Bool;
  };

  /// Per-endpoint health counters and metadata.
  public type EndpointHealth = {
    var successCount : Nat;
    var failureCount : Nat;
    var lastSuccessAt : ?Int;
    var lastFailureAt : ?Int;
    var lastErrorMessage : ?Text;
  };

  /// Snapshot of the rate-limit window.
  public type RateLimitState = {
    var usedWeight : Nat;
    var windowStartAt : Int; // nanoseconds
  };

  /// Cache TTL constants in nanoseconds (pre-computed literals).
  public let EXCHANGE_INFO_TTL : Int = 1_800_000_000_000; // 30 * 60 * 1e9
  public let TICKER_24HR_TTL   : Int =     5_000_000_000; //  5 * 1e9
  public let KLINES_TTL        : Int =     3_000_000_000; //  3 * 1e9

  /// Binance weight per endpoint.
  public let WEIGHT_EXCHANGE_INFO : Nat = 40;
  public let WEIGHT_TICKER_24HR   : Nat = 40;
  public let WEIGHT_KLINES        : Nat = 5;

  /// Binance USDT-M Futures rate limit: 2400 weight per 60-second window.
  public let RATE_LIMIT_MAX    : Nat = 2400;
  public let RATE_LIMIT_WINDOW : Int = 60_000_000_000; // 60 * 1e9

  /// Endpoint identifiers used as Map keys.
  public let EP_EXCHANGE_INFO : Text = "exchangeInfo";
  public let EP_TICKER_24HR   : Text = "ticker24hr";
  public let EP_KLINES        : Text = "klines";
};
