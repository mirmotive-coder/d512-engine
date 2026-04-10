// ─── D512 LAYER 8: EVENT SYSTEM ──────────────────────────────────────────────
// Emit, format, and route engine events into the Zustand diagnostics store.

import type { useEngineStore } from "../store/engine";
import type { EngineEvent, ReleaseState, TierClass } from "../types/d512";

// ─── EVENT TYPE ───────────────────────────────────────────────────────────────

export type EngineEventType =
  | "STATE_CHANGE"
  | "TIER_CHANGE"
  | "UIAK_MATERIAL_CHANGE"
  | "TOP5_CHANGE"
  | "COEFFICIENT_SPIKE"
  | "BLOW_OFF_TRIGGERED"
  | "INVALIDATION_TRIGGERED"
  | "DATA_HEALTH_CHANGE"
  | "FETCH_FAILURE"
  | "ERROR";

// Map EngineEventType to the EngineEvent.type union in d512.ts
function mapToStoreEventType(type: EngineEventType): EngineEvent["type"] {
  switch (type) {
    case "STATE_CHANGE":
      return "STATE_TRANSITION";
    case "TIER_CHANGE":
      return "TIER_CHANGE";
    case "UIAK_MATERIAL_CHANGE":
      return "RANKING_SHIFT";
    case "TOP5_CHANGE":
      return "RANKING_SHIFT";
    case "COEFFICIENT_SPIKE":
      return "IGNITION";
    case "BLOW_OFF_TRIGGERED":
      return "EXHAUSTION";
    case "INVALIDATION_TRIGGERED":
      return "INVALIDATION";
    case "DATA_HEALTH_CHANGE":
      return "FETCH_FAIL";
    case "FETCH_FAILURE":
      return "FETCH_FAIL";
    case "ERROR":
      return "FETCH_FAIL";
    default:
      return "FETCH_FAIL";
  }
}

// ─── EMIT ─────────────────────────────────────────────────────────────────────

type Store = ReturnType<typeof useEngineStore.getState>;

export function emitEvent(
  store: Pick<Store, "appendEvent">,
  type: EngineEventType,
  symbol: string | null,
  detail: string,
): void {
  const event: EngineEvent = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    type: mapToStoreEventType(type),
    symbol,
    detail,
  };
  store.appendEvent(event);
}

// ─── PREDICATES ───────────────────────────────────────────────────────────────

export function shouldEmitStateChange(
  prev: ReleaseState,
  next: ReleaseState,
): boolean {
  return prev !== next;
}

export function shouldEmitUIAKChange(
  prevUIAK: number,
  nextUIAK: number,
): boolean {
  return Math.abs(nextUIAK - prevUIAK) >= 3.0;
}

export function shouldEmitTierChange(
  prev: TierClass,
  next: TierClass,
): boolean {
  return prev !== next;
}

// ─── FORMATTERS ──────────────────────────────────────────────────────────────

export function formatEventSummary(event: EngineEvent): string {
  const sym = event.symbol ? `${event.symbol} ` : "";
  return `${sym}${event.detail}`;
}

export function formatStateChange(
  symbol: string,
  from: ReleaseState,
  to: ReleaseState,
): string {
  return `${symbol} ${from} → ${to}`;
}

export function formatUIAKChange(
  symbol: string,
  from: number,
  to: number,
): string {
  const delta = to - from;
  const sign = delta >= 0 ? "+" : "";
  return `${symbol} UIAK ${Math.round(from)} → ${Math.round(to)} (${sign}${Math.round(delta)})`;
}

export function formatTierChange(
  symbol: string,
  from: TierClass,
  to: TierClass,
): string {
  return `${symbol} tier ${from} → ${to}`;
}
