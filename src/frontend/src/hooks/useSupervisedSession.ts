// ─── SUPERVISED SESSION HOOK ──────────────────────────────────────────────────
// Creates a persistent supervision session for one locked symbol.
// Channel A: independent heartbeat ticking every 100ms, reading store via getState().
// The heartbeat interval lives in a ref — it is NEVER recreated on re-renders.
// Session identity is locked at mount and never replaced by board changes.
//
// STABILIZATION DOCTRINE:
// - Session tracks isDegraded flag to freeze semantic state during degraded periods
// - When DEGRADED or STALLED: frozenState and frozenBlocker preserve last good truth
// - When returning to LIVE: semantic updates unfreeze, but normal hysteresis applies
// - No state upgrades allowed while degraded — only timers continue updating

import { useEffect, useRef, useState } from "react";
import { useEngineStore } from "../store/engine";
import type { ReleaseState } from "../types/d512";

// ─── TYPES ────────────────────────────────────────────────────────────────────

export type SessionStatus = "LIVE" | "DEGRADED" | "STALLED" | "NO_DATA";

export interface SupervisionSession {
  symbolKey: string;
  openedAt: number;
  sessionStatus: SessionStatus;
  lastLiveTick: number;
  lastScoreChange: number;
  lastSnapshotWrite: number;
  currentState: string;
  previousState: string;
  stateSince: number;
  lastMaterialChange: number;
  heartbeatActive: boolean;
  // Degraded mode tracking
  isDegraded: boolean;
  degradedSince: number | null;
  frozenState: ReleaseState | null;
  frozenBlocker: string | null;
}

// What the heartbeat channel exposes to the UI for 200ms-tick components
export interface HeartbeatState {
  now: number;
  sessionStatus: SessionStatus;
  liveTickAgeMs: number;
  scoreAgeMs: number;
  snapshotAgeMs: number;
  // Degraded mode fields for UI rendering
  isDegraded: boolean;
  degradedSince: number | null;
}

// ─── CONSTANTS ────────────────────────────────────────────────────────────────

// 100ms tick — maximum safe browser rate for smooth live timer display
const HEARTBEAT_INTERVAL_MS = 100;
// LIVE: liveTickAge < 20s — relaxed slightly for normal polling variation
const LIVE_THRESHOLD_MS = 20_000;
// STALLED: liveTickAge >= 120s — only for true sustained signal loss (2 minutes)
const DEGRADED_THRESHOLD_MS = 120_000;
// Snap is considered frozen if computedAt hasn't changed in 90s — prevents
// normal batch delays from triggering DEGRADED prematurely
const FROZEN_THRESHOLD_MS = 90_000;
// A score change counts as material if >= 1pt
const MATERIAL_SCORE_DELTA = 1;

// ─── HOOK ─────────────────────────────────────────────────────────────────────

export function useSupervisedSession(symbolKey: string): {
  session: SupervisionSession;
  heartbeat: HeartbeatState;
} {
  // ── Session ref — never triggers re-render on mutation ───────────────────────
  const sessionRef = useRef<SupervisionSession>({
    symbolKey,
    openedAt: Date.now(),
    sessionStatus: "NO_DATA",
    lastLiveTick: Date.now(),
    lastScoreChange: Date.now(),
    lastSnapshotWrite: Date.now(),
    currentState: "IDLE",
    previousState: "IDLE",
    stateSince: Date.now(),
    lastMaterialChange: Date.now(),
    heartbeatActive: false,
    isDegraded: false,
    degradedSince: null,
    frozenState: null,
    frozenBlocker: null,
  });

  // ── Stable refs to track previous values — never trigger re-renders ──────────
  const prevComputedAtRef = useRef<number>(0);
  const prevEntryCoeffRef = useRef<number>(0);
  const prevStateRef = useRef<string>("IDLE");
  const lastComputedAtChangeRef = useRef<number>(Date.now());
  // Track previous session status to detect LIVE → DEGRADED and back transitions
  const prevSessionStatusRef = useRef<SessionStatus>("NO_DATA");

  // ── Heartbeat interval ref — keeps interval ID across renders ────────────────
  // Storing in a ref guarantees the interval is NEVER recreated by re-renders.
  // The useEffect dep is [symbolKey] only — interval only restarts on symbol change.
  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );

  // ── Only the heartbeat tick state is in useState ──────────────────────────────
  // This is the ONLY state that drives 200ms re-renders — all other values are refs.
  const [heartbeat, setHeartbeat] = useState<HeartbeatState>(() => ({
    now: Date.now(),
    sessionStatus: "NO_DATA",
    liveTickAgeMs: 0,
    scoreAgeMs: 0,
    snapshotAgeMs: 0,
    isDegraded: false,
    degradedSince: null,
  }));

  // ── Channel B subscription: update sessionRef.current.lastLiveTick on real data ─
  // This effect subscribes to the Zustand store for THIS symbol only.
  // When computedAt or lastScoredAt changes, we update the session ref synchronously.
  // The heartbeat interval reads these ref values — avoids stale closures entirely.
  useEffect(() => {
    const unsubscribe = useEngineStore.subscribe((state) => {
      const snap = state.symbols.get(symbolKey);
      if (!snap) return;

      const now = Date.now();
      const session = sessionRef.current;

      // Track computedAt changes — real snapshot arrival
      if (
        snap.computedAt !== prevComputedAtRef.current &&
        snap.computedAt > 0
      ) {
        prevComputedAtRef.current = snap.computedAt;
        lastComputedAtChangeRef.current = now;
        session.lastSnapshotWrite = now;
        session.lastLiveTick = now; // real data arrived
      }

      // Track score changes
      const currentEntry = snap.scoringTruth.coefficients.entry;
      const scoreDelta = Math.abs(currentEntry - prevEntryCoeffRef.current);
      if (scoreDelta >= MATERIAL_SCORE_DELTA) {
        prevEntryCoeffRef.current = currentEntry;
        session.lastScoreChange = now;
        if (scoreDelta >= 2) {
          session.lastMaterialChange = now;
        }
      }

      // Track state changes — only reset stateSince on real canonical state change
      const currentState = snap.engineTruth.releaseState;
      if (currentState !== prevStateRef.current) {
        session.previousState = session.currentState;
        session.currentState = currentState;
        session.stateSince = now;
        session.lastMaterialChange = now;
        prevStateRef.current = currentState;
      } else if (session.currentState !== currentState) {
        // Session ref was newly initialized, sync it without resetting stateSince
        session.currentState = currentState;
        prevStateRef.current = currentState;
      }
    });

    return unsubscribe;
  }, [symbolKey]);

  // ── Channel A: independent heartbeat — ref-based, never recreated on re-renders ─
  // The interval callback reads ONLY from refs (sessionRef, prevComputedAtRef, etc.)
  // and from useEngineStore.getState() (non-reactive direct read).
  // setHeartbeat is stable (React guarantees setter identity) — safe to close over.
  // dep array is [symbolKey] ONLY — interval never restarts due to state changes.
  useEffect(() => {
    // Clear any existing interval before starting a new one
    if (heartbeatIntervalRef.current !== null) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }

    sessionRef.current.heartbeatActive = true;

    heartbeatIntervalRef.current = setInterval(() => {
      const now = Date.now();
      // Non-reactive read — does NOT cause a subscription re-render
      const snap = useEngineStore.getState().symbols.get(symbolKey);
      const session = sessionRef.current;

      // ── Compute live tick age from session ref (updated by Channel B) ────────
      // This way: if real data arrives, lastLiveTick is fresh → LIVE
      // If data stops, lastLiveTick grows stale → DEGRADED → STALLED
      //
      // ── CHANNEL A FALLBACK: sync lastLiveTick from ALL available live signals ──
      // Root cause for non-macro DEGRADED: Channel B subscribes to store changes but
      // computedAt on a non-macro symbol may not advance on every Stage 2 cycle if
      // the overwrite guard freezes the canonical (returns existing snapshot unchanged).
      // Fix: check MULTIPLE real pipeline signals — if ANY is newer than lastLiveTick,
      // update it. This keeps the session LIVE as long as the pipeline is running,
      // not only when the specific symbol's computedAt happens to advance.
      //
      // All signals are read from the real store — no fake timestamps invented.
      {
        const storeState = useEngineStore.getState();
        let latestSignal = session.lastLiveTick;

        // Signal 1: symbol's canonical snapshot computedAt (existing fallback)
        if (snap && snap.computedAt > 0 && snap.computedAt > latestSignal) {
          latestSignal = snap.computedAt;
        }

        // Signal 2: symbol's lastScoredAt — set by processSymbol, advances on every
        // Stage 3 deep analysis cycle for this symbol
        if (
          snap?.scoringTruth.lastScoredAt &&
          snap.scoringTruth.lastScoredAt > latestSignal
        ) {
          latestSignal = snap.scoringTruth.lastScoredAt;
        }

        // Signal 3: global pipeline cycle — lastFullCycleAt is set at the END of every
        // Stage 2 ticker cycle (every ~5s). If Stage 2 ran, the pipeline is alive.
        // This is the primary fix for non-macro symbols: their computedAt may not
        // advance if frozen by the overwrite guard, but lastFullCycleAt always advances.
        const lastFullCycleAt = storeState.pollingStatus.lastFullCycleAt;
        if (lastFullCycleAt && lastFullCycleAt > latestSignal) {
          latestSignal = lastFullCycleAt;
        }

        // Signal 4: ranking cycle counter timestamp — advances whenever scoreAndRank runs
        const lastStabilizationAt =
          storeState.diagnostics.rankingTruth.lastStabilizationAt;
        if (lastStabilizationAt && lastStabilizationAt > latestSignal) {
          latestSignal = lastStabilizationAt;
        }

        if (latestSignal > session.lastLiveTick) {
          session.lastLiveTick = latestSignal;
          // Update lastComputedAtChangeRef whenever ANY signal advances lastLiveTick.
          // This prevents the FROZEN_THRESHOLD_MS check from incorrectly triggering
          // DEGRADED when the pipeline is alive but the symbol's own computedAt
          // is not the signal source (e.g. lastFullCycleAt is the active signal).
          lastComputedAtChangeRef.current = now;
          // Also sync prevComputedAtRef if signal came from snap.computedAt specifically
          if (snap && snap.computedAt > 0 && snap.computedAt === latestSignal) {
            prevComputedAtRef.current = snap.computedAt;
          }
        }
      }

      const liveTickAgeMs = now - session.lastLiveTick;
      const scoreAgeMs = now - session.lastScoreChange;
      const snapshotAgeMs = now - session.lastSnapshotWrite;

      // ── Determine session status ──────────────────────────────────────────────
      let sessionStatus: SessionStatus;

      if (!snap || snap.computedAt === 0) {
        sessionStatus = "NO_DATA";
      } else {
        if (liveTickAgeMs < LIVE_THRESHOLD_MS) {
          sessionStatus = "LIVE";
        } else if (liveTickAgeMs < DEGRADED_THRESHOLD_MS) {
          sessionStatus = "DEGRADED";
        } else {
          sessionStatus = "STALLED";
        }

        // Check for frozen computedAt (not updated in 90s despite heartbeat running)
        if (now - lastComputedAtChangeRef.current > FROZEN_THRESHOLD_MS) {
          if (sessionStatus === "LIVE") {
            sessionStatus = "DEGRADED";
          }
        }
      }

      // ── Degraded mode tracking ────────────────────────────────────────────────
      const wasDegraded = session.isDegraded;
      const isNowDegraded =
        sessionStatus === "DEGRADED" || sessionStatus === "STALLED";
      const wasLive = prevSessionStatusRef.current === "LIVE";
      const isNowLive = sessionStatus === "LIVE";

      if (isNowDegraded && !wasDegraded) {
        // Transition into degraded — capture frozen state
        session.isDegraded = true;
        session.degradedSince = now;
        if (snap) {
          session.frozenState = snap.engineTruth.releaseState;
          session.frozenBlocker = snap.engineTruth.blockerReason ?? null;
        }
      } else if (isNowLive && wasDegraded) {
        // Returning to LIVE — unfreeze but do NOT immediately jump state
        // The engine's own hysteresis will guard state updates from here
        session.isDegraded = false;
        session.degradedSince = null;
        // Keep frozenState/frozenBlocker for one more cycle as conservative baseline
        // They will be naturally overwritten on next scoring channel update
      } else if (!isNowDegraded && !isNowLive && sessionStatus === "NO_DATA") {
        // NO_DATA — treat as degraded to preserve last known state
        if (!wasDegraded && snap) {
          session.isDegraded = true;
          session.degradedSince = now;
          session.frozenState = snap.engineTruth.releaseState;
          session.frozenBlocker = snap.engineTruth.blockerReason ?? null;
        }
      }

      // Suppress unused variable warning for wasLive (used implicitly above)
      void wasLive;

      prevSessionStatusRef.current = sessionStatus;
      session.sessionStatus = sessionStatus;

      // ── setHeartbeat — the ONLY React state update in the interval ────────────
      // React 18+ batches these automatically outside event handlers.
      // At 100ms tick, this is 10 state updates/s — well within performance budget.
      // Only heartbeat-derived timer fields — scoring values do NOT belong here.
      setHeartbeat({
        now,
        sessionStatus,
        liveTickAgeMs,
        scoreAgeMs,
        snapshotAgeMs,
        isDegraded: session.isDegraded,
        degradedSince: session.degradedSince,
      });
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      // Cleanup on symbol change or unmount
      if (heartbeatIntervalRef.current !== null) {
        clearInterval(heartbeatIntervalRef.current);
        heartbeatIntervalRef.current = null;
      }
      sessionRef.current.heartbeatActive = false;
    };
    // symbolKey is locked for the session lifetime — intentionally stable dep.
    // Adding ANY other dep here would cause interval restarts on score updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolKey]);

  // Expose session ref as a stable object — consumers must read from heartbeat
  // for timer-driven fields, and from snap for scoring-driven fields.
  return {
    session: sessionRef.current,
    heartbeat,
  };
}

// Re-export for convenience
export { useSupervisedSession as default };
