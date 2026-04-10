// ─── DIAGNOSTICS TAB ─────────────────────────────────────────────────────────
// 8 collapsible diagnostic sections — all collapsed by default

import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { useEngineStore } from "../../store/engine";
import type {
  DataHealthClass,
  DiagnosticsState,
  EngineEvent,
  Top5InvalidationRecord,
} from "../../types/d512";

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function formatTs(ts: number | null): string {
  if (!ts) return "—";
  return `${new Date(ts).toISOString().slice(11, 19)} UTC`;
}

function formatAge(ts: number | null): string {
  if (!ts) return "—";
  const ageS = Math.round((Date.now() - ts) / 1000);
  if (ageS < 60) return `${ageS}s ago`;
  return `${Math.round(ageS / 60)}m ago`;
}

// ─── COLLAPSIBLE SECTION ─────────────────────────────────────────────────────

interface DiagSectionProps {
  id: string;
  title: string;
  summary?: string;
  badge?: string;
  badgeAlert?: boolean;
  children: React.ReactNode;
}

function DiagSection({
  id,
  title,
  summary,
  badge,
  badgeAlert,
  children,
}: DiagSectionProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="border border-border rounded bg-card">
      <button
        type="button"
        className="w-full flex items-center justify-between px-4 py-3 text-xs font-mono uppercase tracking-wider hover:bg-muted/10 transition-colors"
        onClick={() => setOpen((v) => !v)}
        data-ocid={`diag-toggle-${id}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown size={11} className="text-muted-foreground shrink-0" />
          ) : (
            <ChevronRight
              size={11}
              className="text-muted-foreground shrink-0"
            />
          )}
          <span className="text-foreground">{title}</span>
          {summary && (
            <span className="text-muted-foreground/60 text-[10px] normal-case font-normal truncate hidden sm:block">
              — {summary}
            </span>
          )}
        </div>
        {badge && (
          <span
            className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
              badgeAlert
                ? "bg-destructive/20 text-red-300 border border-red-500/30"
                : "bg-muted/30 text-foreground border border-border/40"
            }`}
          >
            {badge}
          </span>
        )}
      </button>
      {open && (
        <div className="border-t border-border/40 px-4 py-3 overflow-auto max-h-72">
          {children}
        </div>
      )}
    </div>
  );
}

// ─── TABLE PRIMITIVES ─────────────────────────────────────────────────────────

function Row({
  label,
  value,
  alert,
}: { label: string; value: string | number; alert?: boolean }) {
  return (
    <div className="flex justify-between text-xs data-mono py-0.5 border-b border-border/20 last:border-0">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className={alert ? "text-destructive" : "text-foreground"}>
        {value}
      </span>
    </div>
  );
}

function TableHead({ cols }: { cols: string[] }) {
  return (
    <div className="flex gap-2 text-[10px] data-mono text-muted-foreground/60 uppercase tracking-wider border-b border-border/30 pb-1 mb-1">
      {cols.map((c) => (
        <span key={c} className="flex-1">
          {c}
        </span>
      ))}
    </div>
  );
}

// ─── NO DATA PLACEHOLDER ─────────────────────────────────────────────────────

function NoData() {
  return (
    <p className="text-muted-foreground text-xs data-mono py-2">
      No data yet — waiting for first cycle
    </p>
  );
}

// ─── REJECTION REASON AGGREGATOR ─────────────────────────────────────────────

function getRejectionReasonCounts(
  reasons: string[],
): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of reasons) {
    counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);
}

// ─── DATA HEALTH BADGE ────────────────────────────────────────────────────────

function HealthBadge({ cls, count }: { cls: DataHealthClass; count: number }) {
  const color =
    cls === "DATA_READY"
      ? "bg-green-500/15 text-green-300 border-green-500/30"
      : cls === "NO_DATA" || cls === "FETCH_FAILED"
        ? "bg-red-500/15 text-red-300 border-red-500/30"
        : "bg-amber-500/15 text-amber-300 border-amber-500/30";

  return (
    <div
      className={`flex items-center justify-between text-[10px] data-mono px-2 py-1 rounded border ${color}`}
    >
      <span>{cls}</span>
      <span className="font-bold">{count}</span>
    </div>
  );
}

// ─── EVENT TYPE BADGE ────────────────────────────────────────────────────────

function EventBadge({ type }: { type: EngineEvent["type"] }) {
  const isUrgent =
    type === "STATE_TRANSITION" ||
    type === "IGNITION" ||
    type === "INVALIDATION";
  const isInfo =
    type === "FETCH_RECOVERY" ||
    type === "PROMOTION" ||
    type === "RANKING_SHIFT";

  return (
    <span
      className={`text-[9px] data-mono px-1.5 py-0.5 rounded border shrink-0 ${
        isUrgent
          ? "bg-red-500/15 text-red-300 border-red-500/30"
          : isInfo
            ? "bg-primary/10 text-primary border-primary/30"
            : "bg-muted/20 text-muted-foreground border-border/30"
      }`}
    >
      {type.replace(/_/g, " ")}
    </span>
  );
}

// ─── SECTION A: HOT PATH TRACE ────────────────────────────────────────────────

function HotPathSection({ diag }: { diag: DiagnosticsState }) {
  const traces = diag.hotPathTrace;
  const avgMs =
    traces.length > 0
      ? Math.round(traces.reduce((s, t) => s + t.durationMs, 0) / traces.length)
      : 0;

  return (
    <DiagSection
      id="hot-path"
      title="A — Hot Path Trace"
      summary={
        traces.length > 0
          ? `last ${traces.length} cycles, avg ${avgMs}ms`
          : undefined
      }
      badge={String(traces.length)}
    >
      {traces.length === 0 ? (
        <NoData />
      ) : (
        <div className="space-y-0.5">
          <TableHead cols={["Time", "Phase", "Ms", "Syms", "Detail"]} />
          {traces.slice(0, 20).map((trace, i) => (
            <div
              key={`${trace.ts}-${i}`}
              className="flex gap-2 text-xs data-mono border-b border-border/15 pb-0.5"
            >
              <span className="text-muted-foreground w-16 shrink-0">
                {formatTs(trace.ts)}
              </span>
              <span className="text-primary w-14 shrink-0">{trace.phase}</span>
              <span className="text-foreground w-10 shrink-0 text-right">
                {trace.durationMs}ms
              </span>
              <span className="text-muted-foreground w-8 shrink-0 text-right">
                {trace.symbolsProcessed}
              </span>
              <span className="text-foreground/70 truncate text-[10px]">
                {trace.detail}
              </span>
            </div>
          ))}
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION B: TIER RUNTIME ─────────────────────────────────────────────────

function TierRuntimeSection({ diag }: { diag: DiagnosticsState }) {
  const total = diag.tierRuntime.reduce((s, t) => s + t.count, 0);

  return (
    <DiagSection
      id="tier-runtime"
      title="B — Tier Runtime Truth"
      summary={`${total} symbols`}
      badge={String(total)}
    >
      {diag.tierRuntime.length === 0 ? (
        <NoData />
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {diag.tierRuntime.map((entry) => {
            const tierColor =
              entry.tier === "CRITICAL"
                ? "border-red-500/40 text-red-300"
                : entry.tier === "HOT"
                  ? "border-amber-500/40 text-amber-300"
                  : entry.tier === "WARM"
                    ? "border-blue-500/40 text-blue-300"
                    : "border-border text-muted-foreground";
            return (
              <div
                key={entry.tier}
                className={`border rounded p-2.5 space-y-1 ${tierColor}`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase font-semibold">
                    {entry.tier}
                  </span>
                  <span className="text-lg font-mono">{entry.count}</span>
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Klines: {entry.klinesFetched ? "YES" : "NO"}
                </div>
                {entry.lastCycleMs && (
                  <div className="text-[10px] text-muted-foreground/60">
                    {entry.lastCycleMs}ms
                  </div>
                )}
                {entry.symbols.length > 0 && (
                  <div className="text-[9px] text-muted-foreground/50 truncate">
                    {entry.symbols.slice(0, 5).join(", ")}
                    {entry.symbols.length > 5 &&
                      ` +${entry.symbols.length - 5}`}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION C: ELIGIBILITY TRUTH ────────────────────────────────────────────

function EligibilitySection({ diag }: { diag: DiagnosticsState }) {
  const e = diag.eligibility;
  const adaptiveActive = e.adaptiveMode;
  const adaptiveBlocked = !!e.adaptiveBlockedReason;

  // Pipeline alert: promoted symbols exist but processSymbol never called
  const showPipelineAlert =
    e.promoted > 0 && e.deepAnalysisRunningCount === 0 && e.q5Count === 0;

  return (
    <DiagSection
      id="eligibility"
      title="C — Eligibility Truth"
      summary={`${e.totalDiscovered} discovered, ${e.tradable} tradable`}
      badge={
        showPipelineAlert
          ? "PIPELINE ALERT"
          : adaptiveActive
            ? "ADAPTIVE"
            : adaptiveBlocked
              ? "PIPELINE BLOCKED"
              : undefined
      }
      badgeAlert={showPipelineAlert || adaptiveActive || adaptiveBlocked}
    >
      {e.totalDiscovered === 0 ? (
        <NoData />
      ) : (
        <div className="space-y-3">
          {/* FIX 6: Pipeline alert banner — unmissable */}
          {showPipelineAlert && (
            <div
              className="flex items-start gap-2 text-xs data-mono px-3 py-2.5 rounded border border-red-500/60 bg-red-500/15 text-red-300"
              data-ocid="pipeline-alert-banner"
            >
              <span className="font-bold shrink-0 text-sm">
                ⚠ PIPELINE ALERT
              </span>
              <span className="leading-relaxed">
                <strong>{e.promoted}</strong> promoted symbols exist but
                processSymbol_started&nbsp;=&nbsp;
                <strong>{e.deepAnalysisRunningCount}</strong> and Q5
                snapshots&nbsp;=&nbsp;<strong>{e.q5Count}</strong>. Promoted
                symbols are not entering canonical pipeline. Check rejection
                reasons below.
              </span>
            </div>
          )}

          {/* Adaptive mode alert */}
          {adaptiveActive && (
            <div className="flex items-center gap-2 text-xs data-mono px-3 py-2 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300">
              <span className="font-bold">⚡</span>
              <span>
                Low Signal Mode active — effective threshold lowered to{" "}
                {e.adaptiveThreshold} (strict: 45)
              </span>
            </div>
          )}

          {/* Adaptive blocked warning — pipeline not yet producing */}
          {!adaptiveActive &&
            adaptiveBlocked &&
            e.adaptiveBlockedReason &&
            !showPipelineAlert && (
              <div className="flex items-start gap-2 text-xs data-mono px-3 py-2 rounded border border-red-500/40 bg-red-500/10 text-red-300">
                <span className="font-bold shrink-0">⚠</span>
                <span>{e.adaptiveBlockedReason}</span>
              </div>
            )}

          {/* Universe pipeline stage counts */}
          <div>
            <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1.5 pb-1 border-b border-border/20">
              Pipeline Audit — Cumulative
            </div>
            <div className="space-y-0.5">
              <Row label="universe_discovered" value={e.totalDiscovered} />
              <Row label="tradable_count" value={e.tradable} />
              <Row label="promoted_count (score ≥ 35)" value={e.promoted} />
              <Row
                label="promoted_pending_process (COLD + promoted)"
                value={e.promotedPendingDeepAnalysis}
                alert={
                  e.promotedPendingDeepAnalysis > 0 &&
                  e.deepAnalysisRunningCount === 0
                }
              />
              <Row
                label="processSymbol_started"
                value={e.deepAnalysisRunningCount}
                alert={e.deepAnalysisRunningCount === 0 && e.promoted > 0}
              />
              <Row
                label="processSymbol_completed"
                value={e.processSymbolCompleted}
                alert={e.processSymbolCompleted === 0 && e.promoted > 0}
              />
              <Row
                label="processSymbol_rejected (completed - Q5)"
                value={e.canonicalSnapshotRejected}
                alert={e.canonicalSnapshotRejected > 0 && e.q5Count === 0}
              />
              <Row
                label="canonical_snapshot_built (Q5)"
                value={e.q5Count}
                alert={e.q5Count === 0 && e.promoted > 0}
              />
              <Row
                label="canonical_snapshot_rejected"
                value={e.canonicalSnapshotRejected}
                alert={e.canonicalSnapshotRejected > 0 && e.q5Count === 0}
              />
              <Row
                label={`passing_uiak_count (≥ ${e.adaptiveThreshold}${adaptiveActive ? " adaptive" : ""})`}
                value={e.passingThreshold}
                alert={e.passingThreshold === 0}
              />
              <Row label="In stabilization buffer" value={e.entryBufferCount} />
              <Row label="In Top 5" value={diag.rankingTruth.top5.length} />
            </div>
          </div>

          {/* Per-cycle counters */}
          <div>
            <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1.5 pb-1 border-b border-border/20">
              Pipeline Audit — This Cycle
              {e.lastCycleTimestamp && (
                <span className="ml-2 normal-case font-normal text-muted-foreground/40">
                  ({e.lastCycleTimestamp.slice(11, 19)} UTC)
                </span>
              )}
            </div>
            <div className="space-y-0.5">
              <Row
                label="cycle: processSymbol_started"
                value={e.cycleProcessSymbolStarted}
                alert={e.cycleProcessSymbolStarted === 0 && e.promoted > 0}
              />
              <Row
                label="cycle: processSymbol_completed"
                value={e.cycleProcessSymbolCompleted}
              />
              <Row
                label="cycle: canonical_built"
                value={e.cycleCanonicalBuilt}
                alert={
                  e.cycleCanonicalBuilt === 0 && e.cycleProcessSymbolStarted > 0
                }
              />
              <Row
                label="cycle: rejected"
                value={e.cycleRejected}
                alert={e.cycleRejected > 0 && e.cycleCanonicalBuilt === 0}
              />
            </div>
          </div>

          {/* Deep-analysis queue truth */}
          <div>
            <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1.5 pb-1 border-b border-border/20">
              Deep-Analysis Queue Truth
            </div>
            <div className="space-y-0.5">
              <Row
                label="deep_analysis_queue_size"
                value={e.deepAnalysisQueueSize}
                alert={e.deepAnalysisQueueSize === 0 && e.promoted > 0}
              />
              <Row
                label="deep_analysis_running_count"
                value={e.deepAnalysisRunningCount}
                alert={e.deepAnalysisRunningCount === 0 && e.promoted > 0}
              />
              <Row
                label="deep_analysis_completed_count"
                value={e.processSymbolCompleted}
                alert={e.processSymbolCompleted === 0 && e.promoted > 0}
              />
              <Row
                label="deep_analysis_rejected_count"
                value={e.canonicalSnapshotRejected}
                alert={e.canonicalSnapshotRejected > 0 && e.q5Count === 0}
              />
              <Row
                label="canonical_snapshot_success_count (cumul.)"
                value={e.canonicalSnapshotSuccessCount}
                alert={e.canonicalSnapshotSuccessCount === 0 && e.promoted > 0}
              />
              <Row label="Currently processing" value={e.currentlyProcessing} />
              <Row
                label="Rejected before deep analysis"
                value={e.rejectedBeforeDeepAnalysis}
              />
            </div>
            {/* canonical_snapshot_rejection_reasons map */}
            {Object.keys(e.canonicalSnapshotRejectionReasonMap ?? {}).length >
              0 && (
              <div className="mt-2">
                <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1">
                  canonical_snapshot_rejection_reasons
                </div>
                <div className="space-y-0.5">
                  {Object.entries(e.canonicalSnapshotRejectionReasonMap ?? {})
                    .sort(([, a], [, b]) => b - a)
                    .slice(0, 8)
                    .map(([reason, count]) => (
                      <div
                        key={reason}
                        className="flex justify-between text-[10px] data-mono"
                      >
                        <span className="text-destructive truncate">
                          {reason}
                        </span>
                        <span className="text-foreground ml-2 shrink-0">
                          ×{count}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}
            {/* Fallback: old flat rejection reasons list */}
            {e.canonicalSnapshotRejectionReasons.length > 0 &&
              Object.keys(e.canonicalSnapshotRejectionReasonMap ?? {})
                .length === 0 && (
                <div className="mt-2">
                  <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1">
                    Top rejection reasons
                  </div>
                  <div className="space-y-0.5">
                    {getRejectionReasonCounts(
                      e.canonicalSnapshotRejectionReasons,
                    )
                      .slice(0, 5)
                      .map(({ reason, count }) => (
                        <div
                          key={reason}
                          className="flex justify-between text-[10px] data-mono"
                        >
                          <span className="text-destructive truncate">
                            {reason}
                          </span>
                          <span className="text-foreground ml-2 shrink-0">
                            ×{count}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              )}
          </div>

          {/* Lane breakdown */}
          <div>
            <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider mb-1.5 pb-1 border-b border-border/20">
              Lane Breakdown
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {[
                { label: "Macro Core", value: e.macroCore },
                { label: "Stablecoin", value: e.stablecoin },
                { label: "Wrapped", value: e.wrapped },
                { label: "Thin", value: e.thin, alert: e.thin > 20 },
                { label: "Invalid", value: e.invalid, alert: e.invalid > 0 },
                { label: "Excluded", value: e.excluded },
              ].map(({ label, value, alert }) => (
                <div
                  key={label}
                  className={`flex justify-between text-xs data-mono px-2 py-1.5 rounded border ${
                    alert
                      ? "border-red-500/30 bg-red-500/10"
                      : "border-border/30 bg-muted/10"
                  }`}
                >
                  <span className="text-muted-foreground">{label}</span>
                  <span
                    className={
                      alert ? "text-red-300 font-bold" : "text-foreground"
                    }
                  >
                    {value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION D: FRESHNESS TRUTH ───────────────────────────────────────────────

function FreshnessSection({ diag }: { diag: DiagnosticsState }) {
  const f = diag.freshness;
  const hasFreshness =
    f.symbolsWithFreshTicker > 0 || f.symbolsWithStaleTicker > 0;

  const tfData = [
    {
      label: "Ticker",
      counts: [
        {
          cls: "DATA_READY" as DataHealthClass,
          count: f.symbolsWithFreshTicker,
        },
        {
          cls: "DATA_STALE" as DataHealthClass,
          count: f.symbolsWithStaleTicker,
        },
        { cls: "NO_DATA" as DataHealthClass, count: f.symbolsWithNoTicker },
      ],
    },
    {
      label: "Klines",
      counts: [
        {
          cls: "DATA_READY" as DataHealthClass,
          count: f.symbolsWithFreshKlines,
        },
        {
          cls: "DATA_STALE" as DataHealthClass,
          count: f.symbolsWithStaleKlines,
        },
        { cls: "NO_DATA" as DataHealthClass, count: f.symbolsWithNoKlines },
      ],
    },
  ];

  return (
    <DiagSection
      id="freshness"
      title="D — Freshness Truth"
      summary={
        hasFreshness ? `${f.symbolsWithFreshTicker} fresh ticker` : undefined
      }
    >
      {!hasFreshness ? (
        <NoData />
      ) : (
        <div className="grid grid-cols-2 gap-4">
          {tfData.map((tf) => (
            <div key={tf.label}>
              <div className="text-[10px] data-mono text-muted-foreground/60 uppercase tracking-wider mb-1.5">
                {tf.label}
              </div>
              <div className="space-y-1">
                {tf.counts.map(({ cls, count }) => (
                  <HealthBadge key={cls} cls={cls} count={count} />
                ))}
              </div>
            </div>
          ))}
          <Row label="Oldest Ticker" value={formatAge(f.oldestTickerAge)} />
          <Row label="Oldest Kline" value={formatAge(f.oldestKlineAge)} />
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION E: EVENT TRUTH ───────────────────────────────────────────────────

function EventTruthSection({ diag }: { diag: DiagnosticsState }) {
  const [eventFilter, setEventFilter] = useState<EngineEvent["type"] | "ALL">(
    "ALL",
  );
  const events = diag.events;

  const filtered = useMemo(() => {
    if (eventFilter === "ALL") return events.slice(0, 50);
    return events.filter((e) => e.type === eventFilter).slice(0, 50);
  }, [events, eventFilter]);

  const eventTypes: Array<EngineEvent["type"] | "ALL"> = [
    "ALL",
    "STATE_TRANSITION",
    "IGNITION",
    "TIER_CHANGE",
    "RANKING_SHIFT",
    "FETCH_FAIL",
    "FETCH_RECOVERY",
    "INVALIDATION",
  ];

  return (
    <DiagSection
      id="event-truth"
      title="E — Event Truth"
      summary={events.length > 0 ? `${events.length} events` : undefined}
      badge={String(events.length)}
    >
      {events.length === 0 ? (
        <NoData />
      ) : (
        <>
          <div className="flex flex-wrap gap-1 mb-3">
            {eventTypes.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setEventFilter(t)}
                className={`text-[9px] data-mono px-1.5 py-0.5 rounded border transition-colors ${
                  eventFilter === t
                    ? "border-primary text-foreground bg-primary/10"
                    : "border-border/30 text-muted-foreground hover:border-border"
                }`}
              >
                {t.replace(/_/g, " ")}
              </button>
            ))}
          </div>
          <div className="space-y-0.5">
            {filtered.map((evt) => (
              <div
                key={evt.id}
                className="flex gap-2 text-xs data-mono border-b border-border/15 pb-0.5"
              >
                <span className="text-muted-foreground/70 w-16 shrink-0">
                  {formatTs(evt.ts)}
                </span>
                <EventBadge type={evt.type} />
                <span className="text-foreground/70 w-20 shrink-0 truncate">
                  {evt.symbol ?? "—"}
                </span>
                <span className="text-foreground/60 text-[10px] truncate">
                  {evt.detail}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </DiagSection>
  );
}

// ─── SECTION F: RANKING TRUTH ────────────────────────────────────────────────

function RankingSection({ diag }: { diag: DiagnosticsState }) {
  const r = diag.rankingTruth;

  return (
    <DiagSection
      id="ranking"
      title="F — Ranking Truth"
      summary={
        r.cycleCount > 0
          ? `cycle ${r.cycleCount}, ${r.top5.length} ranked`
          : undefined
      }
    >
      {r.cycleCount === 0 ? (
        <NoData />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-x-8">
            <Row label="Cycle Count" value={r.cycleCount} />
            <Row label="Last Stable" value={formatTs(r.lastStabilizationAt)} />
            <Row label="Window (ms)" value={r.stabilizationWindowMs} />
            <Row label="Candidates" value={r.candidates.length} />
          </div>

          {r.top5.length > 0 && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-mono mb-2">
                Top 5 UIAK Breakdown
              </div>
              <div className="space-y-1.5">
                {r.top5.map((item, i) => (
                  <div key={item.symbol} className="flex items-center gap-2">
                    <span className="text-muted-foreground text-xs data-mono w-5 shrink-0">
                      #{i + 1}
                    </span>
                    <span className="text-foreground text-xs data-mono w-24 shrink-0">
                      {item.symbol}
                    </span>
                    <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${item.uiak}%`,
                          background:
                            item.uiak >= 70
                              ? "oklch(0.6 0.19 22)"
                              : item.uiak >= 50
                                ? "oklch(0.75 0.18 88)"
                                : "oklch(0.72 0.2 145)",
                        }}
                      />
                    </div>
                    <span className="text-primary text-xs data-mono w-8 text-right">
                      {item.uiak}
                    </span>
                    <span className="text-muted-foreground text-[10px] data-mono w-20 truncate">
                      {item.state.replace(/_/g, " ")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(r.addedThisCycle.length > 0 || r.droppedThisCycle.length > 0) && (
            <div className="flex gap-4 text-[11px] data-mono">
              {r.addedThisCycle.length > 0 && (
                <span className="text-green-400">
                  ↑ Added: {r.addedThisCycle.join(", ")}
                </span>
              )}
              {r.droppedThisCycle.length > 0 && (
                <span className="text-red-400">
                  ↓ Dropped: {r.droppedThisCycle.join(", ")}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION G: FETCH HEALTH ─────────────────────────────────────────────────

function FetchHealthSection({ diag }: { diag: DiagnosticsState }) {
  const fh = diag.fetchHealth;
  const totalOk = fh.reduce((s, h) => s + h.successCount, 0);
  const totalFail = fh.reduce((s, h) => s + h.failCount, 0);

  return (
    <DiagSection
      id="fetch-health"
      title="G — Fetch Health"
      summary={`${totalOk} ok, ${totalFail} failed`}
      badge={totalFail > 0 ? String(totalFail) : undefined}
      badgeAlert={totalFail > 0}
    >
      <div className="space-y-3">
        {fh.map((h) => {
          const dotClass =
            h.consecutiveFails === 0 && h.lastSuccess !== null
              ? "health-ready"
              : h.consecutiveFails > 0 && h.consecutiveFails < 3
                ? "health-degraded"
                : "health-failed";
          return (
            <div
              key={h.endpoint}
              className="border border-border/30 rounded p-2.5"
            >
              <div className="flex items-center gap-2 mb-2">
                <div className={`health-dot ${dotClass}`} />
                <span className="text-xs font-mono text-foreground uppercase font-semibold">
                  {h.endpoint}
                </span>
                {h.latencyMs !== null && (
                  <span className="text-xs data-mono text-muted-foreground ml-auto">
                    {h.latencyMs}ms
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-x-4">
                <Row label="Success" value={h.successCount} />
                <Row label="Fail" value={h.failCount} alert={h.failCount > 0} />
                <Row
                  label="Consec. Fails"
                  value={h.consecutiveFails}
                  alert={h.consecutiveFails >= 3}
                />
                <Row label="Last Success" value={formatTs(h.lastSuccess)} />
                <Row label="Last Attempt" value={formatTs(h.lastAttempt)} />
                {h.lastError && (
                  <Row label="Last Error" value={h.lastError} alert />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </DiagSection>
  );
}

// ─── SECTION H: ERROR LOG ─────────────────────────────────────────────────────

function ErrorLogSection({ diag }: { diag: DiagnosticsState }) {
  const errors = diag.errorLog;
  const [sevFilter, setSevFilter] = useState<"ALL" | "WARN" | "ERROR">("ALL");

  // Filter by severity — source contains "WARN" for warnings, otherwise ERROR
  const filtered = useMemo(() => {
    const base =
      sevFilter === "ALL"
        ? errors
        : sevFilter === "WARN"
          ? errors.filter(
              (e) =>
                e.source.toUpperCase().includes("WARN") ||
                e.message.toUpperCase().includes("WARN"),
            )
          : errors.filter(
              (e) =>
                !e.source.toUpperCase().includes("WARN") &&
                !e.message.toUpperCase().includes("WARN"),
            );
    return base.slice(0, 100);
  }, [errors, sevFilter]);

  const recentErrors = errors.slice(0, 50);
  const hasCritical = recentErrors.length >= 5;

  return (
    <DiagSection
      id="error-log"
      title="H — Error Log"
      summary={errors.length > 0 ? `${errors.length} errors` : "clean"}
      badge={errors.length > 0 ? String(errors.length) : undefined}
      badgeAlert={hasCritical}
    >
      {hasCritical && (
        <div className="mb-3 flex items-center gap-2 text-xs data-mono text-red-300 bg-red-500/10 border border-red-500/30 rounded px-3 py-2">
          <span className="font-bold">⚠</span>
          <span>
            {recentErrors.length}+ errors in recent window — system health
            degraded
          </span>
        </div>
      )}

      <div className="flex gap-1.5 mb-3">
        {(["ALL", "WARN", "ERROR"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setSevFilter(f)}
            className={`text-[9px] data-mono px-1.5 py-0.5 rounded border transition-colors ${
              sevFilter === f
                ? "border-primary text-foreground bg-primary/10"
                : "border-border/30 text-muted-foreground hover:border-border"
            }`}
          >
            {f}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="text-green-400 text-xs data-mono">
          No errors — system clean
        </p>
      ) : (
        <div className="space-y-0.5">
          {filtered.map((err, i) => (
            <div
              key={`${err.ts}-${i}`}
              className="flex gap-2 text-xs data-mono border-b border-border/15 pb-0.5"
            >
              <span className="text-muted-foreground/70 w-16 shrink-0">
                {formatTs(err.ts)}
              </span>
              <span className="text-amber-300 w-16 shrink-0 text-[10px]">
                {err.source}
              </span>
              <span className="text-destructive truncate text-[10px]">
                {err.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </DiagSection>
  );
}

// ─── SECTION I: TOP 5 INVALIDATION LOG ──────────────────────────────────────

function Top5InvalidationSection({
  records,
}: {
  records: Top5InvalidationRecord[];
}) {
  const displayed = records.slice(0, 10);

  return (
    <DiagSection
      id="top5-invalidation"
      title="I — Top 5 Invalidation Log"
      summary={
        records.length > 0
          ? `${records.length} exit${records.length !== 1 ? "s" : ""} recorded`
          : "no exits yet"
      }
      badge={records.length > 0 ? String(records.length) : undefined}
    >
      {records.length === 0 ? (
        <p className="text-muted-foreground text-xs data-mono py-2">
          No Top 5 changes recorded yet
        </p>
      ) : (
        <div className="space-y-0.5">
          <TableHead cols={["Time", "Symbol", "State", "UIAK", "Reason"]} />
          {displayed.map((rec, i) => (
            <div
              key={`${rec.symbol}-${rec.timestamp}-${i}`}
              className="flex gap-2 text-[10px] data-mono border-b border-border/15 pb-0.5"
            >
              <span className="text-muted-foreground/70 w-16 shrink-0">
                {rec.timestamp.slice(11, 19)} UTC
              </span>
              <span className="text-foreground w-20 shrink-0 truncate font-medium">
                {rec.symbol}
              </span>
              <span className="text-amber-300/80 w-24 shrink-0 truncate">
                {rec.stateAtExit.replace(/_/g, " ")}
              </span>
              <span className="text-muted-foreground w-8 shrink-0 text-right">
                {rec.uiakAtExit}
              </span>
              <span className="text-muted-foreground/60 truncate">
                {rec.reason}
              </span>
            </div>
          ))}
        </div>
      )}
    </DiagSection>
  );
}

// ─── DIAGNOSTICS TAB ─────────────────────────────────────────────────────────

export function DiagnosticsTab() {
  const diag = useEngineStore((s) => s.diagnostics);
  const pollingStatus = useEngineStore((s) => s.pollingStatus);
  const cycleCount = diag.rankingTruth.cycleCount;

  return (
    <div className="p-4 space-y-2" data-ocid="diagnostics-tab">
      <div className="flex items-center gap-3 mb-4">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground font-mono font-semibold">
          Diagnostics Surface
        </h2>
        <span className="text-[11px] data-mono text-muted-foreground/60">
          Cycle {cycleCount} · {pollingStatus.stage}
        </span>
        <span className="text-[10px] data-mono text-muted-foreground/40">
          All sections collapsed by default
        </span>
      </div>

      <HotPathSection diag={diag} />
      <TierRuntimeSection diag={diag} />
      <EligibilitySection diag={diag} />
      <FreshnessSection diag={diag} />
      <EventTruthSection diag={diag} />
      <RankingSection diag={diag} />
      <FetchHealthSection diag={diag} />
      <ErrorLogSection diag={diag} />
      <Top5InvalidationSection records={diag.top5InvalidationLog} />
    </div>
  );
}
