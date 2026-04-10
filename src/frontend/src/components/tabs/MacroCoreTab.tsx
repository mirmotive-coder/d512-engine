// ─── MACRO CORE TAB ──────────────────────────────────────────────────────────
// BTC, ETH, BNB, SOL — macro regime context cards.
// Displays MacroCoefficients (Macro Permission, Regime Strength, Release Bias,
// Compression Bias) and MacroState badge — NOT Release Entry/Hold/Continuation semantics.

import { useNavigate } from "@tanstack/react-router";
import { TrendingDown, TrendingUp } from "lucide-react";
import { Line, LineChart, ResponsiveContainer } from "recharts";
import {
  getMacroStateColor,
  getMacroStateLabel,
} from "../../engine/state-machine";
import { MACRO_SYMBOLS } from "../../lib/constants";
import { useEngineStore } from "../../store/engine";
import type {
  CanonicalSymbolSnapshot,
  MacroCoefficients,
  MacroState,
} from "../../types/d512";

// ─── MACRO SYMBOL NAMES ───────────────────────────────────────────────────────

const MACRO_NAMES: Record<string, string> = {
  BTCUSDT: "Bitcoin",
  ETHUSDT: "Ethereum",
  BNBUSDT: "BNB Chain",
  SOLUSDT: "Solana",
};

// ─── MACRO STATE BADGE ────────────────────────────────────────────────────────

function MacroStateBadge({ state }: { state: MacroState }) {
  const label = getMacroStateLabel(state);
  const color = getMacroStateColor(state);

  // Map HSL color to Tailwind-friendly classes
  const cls =
    state === "PERMITTING" || state === "STRONG_TREND"
      ? "bg-green-500/15 text-green-300 border-green-500/40"
      : state === "BUILDING_PRESSURE" || state === "COMPRESSING"
        ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
        : state === "EXHAUSTING"
          ? "bg-purple-500/15 text-purple-300 border-purple-500/40"
          : state === "RANGING"
            ? "bg-blue-500/15 text-blue-300/70 border-blue-500/30"
            : "bg-muted/20 text-muted-foreground border-border/30";

  void color; // used for future SVG references

  return (
    <span
      className={`text-[10px] data-mono uppercase tracking-wider border rounded px-2 py-0.5 ${cls}`}
      title="Macro regime state — not a release entry signal"
    >
      {label}
    </span>
  );
}

// ─── MACRO COEFFICIENT BAR ────────────────────────────────────────────────────

interface MacroCoeffBarProps {
  label: string;
  value: number;
  description: string;
  color: "green" | "amber" | "blue" | "purple";
}

function MacroCoeffBar({
  label,
  value,
  description,
  color,
}: MacroCoeffBarProps) {
  const fillCls =
    color === "green"
      ? "bg-green-500/60"
      : color === "amber"
        ? "bg-amber-500/60"
        : color === "blue"
          ? "bg-blue-500/60"
          : "bg-purple-500/60";

  const textCls =
    value >= 70
      ? color === "green"
        ? "text-green-300"
        : color === "amber"
          ? "text-amber-300"
          : color === "blue"
            ? "text-blue-300"
            : "text-purple-300"
      : "text-muted-foreground";

  return (
    <div className="space-y-0.5">
      <div className="flex justify-between items-center">
        <span
          className="text-[10px] data-mono text-muted-foreground/70 truncate"
          title={description}
        >
          {label}
        </span>
        <span className={`text-[10px] data-mono font-semibold ${textCls}`}>
          {value}
        </span>
      </div>
      <div className="h-1 bg-muted/30 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${fillCls}`}
          style={{ width: `${Math.min(100, value)}%` }}
        />
      </div>
    </div>
  );
}

// ─── UIAK GAUGE (LARGE) ───────────────────────────────────────────────────────
// For Macro Core: shows weighted composite of macro coefficients, NOT uiak.total.
// Formula: macroPermission*0.4 + regimeStrength*0.3 + releaseBias*0.2 + compressionBias*0.1
// If macroCoefficients unavailable, falls back to uiak.total.

function computeMacroCompositeScore(
  macroCoefficients: MacroCoefficients | undefined,
  uiakTotal: number,
): { score: number; label: string } {
  if (!macroCoefficients) {
    return { score: uiakTotal, label: "UIAK" };
  }
  const { macroPermission, regimeStrength, releaseBias, compressionBias } =
    macroCoefficients;
  const composite = Math.round(
    macroPermission * 0.4 +
      regimeStrength * 0.3 +
      releaseBias * 0.2 +
      compressionBias * 0.1,
  );
  return { score: composite, label: "Macro Score" };
}

function MacroGauge({
  macroCoefficients,
  uiakTotal,
}: {
  macroCoefficients: MacroCoefficients | undefined;
  uiakTotal: number;
}) {
  const { score, label } = computeMacroCompositeScore(
    macroCoefficients,
    uiakTotal,
  );
  const radius = 38;
  const cx = 50;
  const cy = 50;
  const sweepAngle = (score / 100) * 180;

  function polarToCartesian(angle: number, r: number) {
    const a = ((angle - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }

  function describeArc(start: number, end: number, r: number) {
    const s = polarToCartesian(start, r);
    const e = polarToCartesian(end, r);
    const largeArc = end - start > 180 ? 1 : 0;
    return `M ${s.x} ${s.y} A ${r} ${r} 0 ${largeArc} 1 ${e.x} ${e.y}`;
  }

  const color =
    score >= 80
      ? "oklch(0.6 0.19 22)"
      : score >= 60
        ? "oklch(0.75 0.18 88)"
        : score >= 40
          ? "oklch(0.72 0.2 145)"
          : "oklch(0.52 0.02 0)";

  return (
    <div className="flex flex-col items-center gap-0.5">
      <svg viewBox="0 0 100 58" className="w-36 h-20" aria-hidden="true">
        <title>{label} gauge</title>
        <path
          d={describeArc(-180, 0, radius)}
          fill="none"
          stroke="oklch(0.22 0 0)"
          strokeWidth="7"
          strokeLinecap="round"
        />
        {score > 0 && (
          <path
            d={describeArc(-180, -180 + sweepAngle, radius)}
            fill="none"
            stroke={color}
            strokeWidth="7"
            strokeLinecap="round"
          />
        )}
        <text
          x={cx}
          y={50}
          textAnchor="middle"
          fontSize="20"
          fontWeight="700"
          fontFamily="var(--font-mono)"
          fill="oklch(0.96 0 0)"
        >
          {score}
        </text>
        <text
          x="7"
          y="57"
          fontSize="7"
          fill="oklch(0.5 0 0)"
          fontFamily="var(--font-mono)"
        >
          0
        </text>
        <text
          x="82"
          y="57"
          fontSize="7"
          fill="oklch(0.5 0 0)"
          fontFamily="var(--font-mono)"
        >
          100
        </text>
      </svg>
      <span className="text-[9px] data-mono text-muted-foreground/60 uppercase tracking-wider">
        {label}
      </span>
    </div>
  );
}

// ─── SPARKLINE ────────────────────────────────────────────────────────────────

function MacroSparkline({ data }: { data: number[] }) {
  if (data.length < 3) return null;
  const chartData = data.map((v, i) => ({ i, v }));
  const isUp = data[data.length - 1] >= data[0];
  const stroke = isUp ? "oklch(0.72 0.2 145)" : "oklch(0.6 0.19 22)";

  return (
    <div className="w-full h-10 opacity-70">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData}>
          <Line
            type="monotone"
            dataKey="v"
            stroke={stroke}
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ─── MACRO COEFFICIENTS DISPLAY ───────────────────────────────────────────────

function MacroCoefficientsDisplay({ coeffs }: { coeffs: MacroCoefficients }) {
  return (
    <div className="space-y-2">
      <div className="text-[9px] data-mono text-muted-foreground/50 uppercase tracking-wider pb-1 border-b border-border/20">
        Macro Regime Context
      </div>
      <MacroCoeffBar
        label="Macro Permission"
        value={coeffs.macroPermission}
        description="How permissive macro environment is for release candidates — higher = releases more likely to ignite"
        color="green"
      />
      <MacroCoeffBar
        label="Regime Strength"
        value={coeffs.regimeStrength}
        description="Strength and clarity of current macro regime — higher = clearer trending vs ranging"
        color="amber"
      />
      <MacroCoeffBar
        label="Release Bias"
        value={coeffs.releaseBias}
        description="Macro bias toward bullish continuation — higher = macro supports release candidates"
        color="blue"
      />
      <MacroCoeffBar
        label="Compression Bias"
        value={coeffs.compressionBias}
        description="Degree of compression / potential energy building — higher = tighter range, energy accumulating"
        color="purple"
      />
    </div>
  );
}

// ─── MACRO CARD ───────────────────────────────────────────────────────────────

interface MacroCardProps {
  snap: CanonicalSymbolSnapshot;
  onClick: () => void;
}

function MacroCard({ snap, onClick }: MacroCardProps) {
  const {
    identity,
    market,
    scoringTruth,
    dataTruth,
    presentationTruth,
    macroCoefficients,
  } = snap;
  const pct = market.priceChangePercent24h;
  const isUp = pct >= 0;
  const dotClass =
    presentationTruth.healthDotColor === "green"
      ? "health-ready"
      : presentationTruth.healthDotColor === "yellow"
        ? "health-degraded"
        : presentationTruth.healthDotColor === "red"
          ? "health-failed"
          : "bg-muted-foreground/40";

  const lastUpdated = dataTruth.lastFetchedAt
    ? `${new Date(dataTruth.lastFetchedAt).toISOString().slice(11, 19)} UTC`
    : "—";

  // Macro state comes from macroCoefficients — never from engineTruth.releaseState
  const macroState: MacroState =
    macroCoefficients?.macroState ?? "REGIME_UNCLEAR";

  // Card border based on macro state — not release state
  const borderClass =
    macroState === "PERMITTING" || macroState === "STRONG_TREND"
      ? "border-green-500/50"
      : macroState === "BUILDING_PRESSURE" || macroState === "COMPRESSING"
        ? "border-amber-500/40"
        : macroState === "EXHAUSTING"
          ? "border-purple-500/40"
          : "border-border";

  return (
    <button
      type="button"
      onClick={onClick}
      className={`bg-card border-2 ${borderClass} rounded p-4 flex flex-col gap-3 hover:border-primary/50 hover:bg-card/80 transition-all duration-150 text-left cursor-pointer shadow-card-dark`}
      data-ocid={`macro-card-${identity.symbol}`}
    >
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-base font-bold text-foreground">
              {identity.symbol}
            </span>
            <div className={`health-dot ${dotClass}`} />
          </div>
          <div className="text-xs text-muted-foreground font-mono mt-0.5">
            {MACRO_NAMES[identity.symbol] ?? identity.baseAsset}
          </div>
        </div>
        {/* MacroState badge — NOT Release state */}
        <MacroStateBadge state={macroState} />
      </div>

      {/* Gauge: shows composite macro score (macroPermission*0.4 + regimeStrength*0.3 + releaseBias*0.2 + compressionBias*0.1) */}
      <div className="flex justify-center">
        <MacroGauge
          macroCoefficients={macroCoefficients}
          uiakTotal={scoringTruth.uiak.total}
        />
      </div>

      {/* Price + change */}
      <div className="flex items-center justify-between">
        <span className="data-mono text-sm font-semibold text-foreground">
          {market.price > 0
            ? `$${market.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}`
            : "—"}
        </span>
        <span
          className={`flex items-center gap-1 data-mono text-sm font-semibold ${isUp ? "text-green-400" : "text-red-400"}`}
        >
          {isUp ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
          {pct > 0 ? "+" : ""}
          {pct.toFixed(2)}%
        </span>
      </div>

      {/* Macro-specific coefficients — semantic truth for macro regime */}
      {macroCoefficients ? (
        <MacroCoefficientsDisplay coeffs={macroCoefficients} />
      ) : (
        <div className="text-[10px] data-mono text-muted-foreground/40 text-center py-2">
          Awaiting macro analysis…
        </div>
      )}

      {/* Sparkline */}
      {presentationTruth.sparklineData.length >= 3 && (
        <MacroSparkline data={presentationTruth.sparklineData} />
      )}

      {/* Footer: macro state label + timestamp */}
      <div className="flex items-center justify-between">
        <span className="text-[10px] data-mono text-muted-foreground/60 uppercase tracking-wider">
          {identity.tfMode}
        </span>
        <span className="text-[10px] data-mono text-muted-foreground/60">
          {lastUpdated}
        </span>
      </div>
    </button>
  );
}

// ─── SKELETON ────────────────────────────────────────────────────────────────

function MacroSkeleton() {
  return (
    <div className="bg-card border border-border rounded p-4 flex flex-col gap-3 animate-pulse">
      <div className="h-4 w-24 bg-muted rounded" />
      <div className="h-20 w-36 mx-auto bg-muted rounded" />
      <div className="h-4 w-full bg-muted rounded" />
      <div className="space-y-2">
        <div className="h-3 w-full bg-muted/50 rounded" />
        <div className="h-3 w-full bg-muted/50 rounded" />
        <div className="h-3 w-full bg-muted/50 rounded" />
        <div className="h-3 w-full bg-muted/50 rounded" />
      </div>
    </div>
  );
}

// ─── MACRO CORE TAB ───────────────────────────────────────────────────────────

export function MacroCoreTab() {
  const navigate = useNavigate();
  const symbols = useEngineStore((s) => s.symbols);
  const isInitialized = useEngineStore((s) => s.isInitialized);

  const macroSnaps = MACRO_SYMBOLS.map((sym) => symbols.get(sym));

  return (
    <div className="p-4" data-ocid="macro-core-tab">
      {/* Section header */}
      <div className="mb-5">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground font-mono font-semibold">
          Macro Regime Context
        </h2>
        <p className="text-[11px] text-muted-foreground/60 font-mono mt-1">
          BTC · ETH · BNB · SOL — regime context only. These set direction
          permission for the release universe.{" "}
          <span className="text-muted-foreground/40">
            No release entry signals on macro assets.
          </span>
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {macroSnaps.map((snap, idx) =>
          snap && isInitialized ? (
            <MacroCard
              key={snap.identity.symbol}
              snap={snap}
              onClick={() =>
                navigate({
                  to: "/symbol/$symbol",
                  params: { symbol: snap.identity.symbol },
                })
              }
            />
          ) : (
            <MacroSkeleton key={MACRO_SYMBOLS[idx]} />
          ),
        )}
      </div>
    </div>
  );
}
