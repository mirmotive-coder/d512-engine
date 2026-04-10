// ─── D512 DASHBOARD ──────────────────────────────────────────────────────────
// Main tabbed dashboard — reads ?tab= URL param, shows global polling status

import { useNavigate, useSearch } from "@tanstack/react-router";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { InitStatePanel } from "../components/InitStatePanel";
import { Layout, type TabId } from "../components/Layout";
import { DiagnosticsTab } from "../components/tabs/DiagnosticsTab";
import { MacroCoreTab } from "../components/tabs/MacroCoreTab";
import { PressureCandidatesTab } from "../components/tabs/PressureCandidatesTab";
import { ReleaseTOPTab } from "../components/tabs/ReleaseTOPTab";
import { restartPolling } from "../lib/polling-engine";
import { useEngineStore } from "../store/engine";

// ─── POLLING STATUS INDICATOR ────────────────────────────────────────────────

function GlobalPollingStatus() {
  const status = useEngineStore((s) => s.pollingStatus);
  const { isRunning, lastFullCycleAt, errorMessage } = status;

  if (!isRunning) {
    return (
      <div className="flex items-center gap-1.5 text-xs data-mono text-muted-foreground">
        <div className="health-dot health-failed" />
        <span>OFFLINE</span>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="flex items-center gap-1.5 text-xs data-mono text-destructive">
        <AlertTriangle size={11} />
        <span className="truncate max-w-40">{errorMessage}</span>
      </div>
    );
  }

  const ageMs = lastFullCycleAt ? Date.now() - lastFullCycleAt : null;
  const isStale = ageMs !== null && ageMs > 30_000;
  const isDead = ageMs !== null && ageMs > 60_000;

  if (isDead) {
    return (
      <div className="flex items-center gap-1.5 text-xs data-mono text-destructive">
        <div className="health-dot health-failed" />
        <span>DISCONNECTED — No fresh data</span>
      </div>
    );
  }

  if (isStale) {
    return (
      <div className="flex items-center gap-1.5 text-xs data-mono text-amber-400">
        <div className="health-dot health-degraded" />
        <span>DEGRADED — Last data {Math.round((ageMs ?? 0) / 1000)}s ago</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5 text-xs data-mono text-green-400">
      <div className="health-dot health-ready" />
      <span>LIVE — Polling Binance</span>
    </div>
  );
}

// ─── INIT PROGRESS BANNER (shown after 3s if init still running) ──────────────

function InitProgressBanner() {
  const initState = useEngineStore((s) => s.initState);
  const [showBanner, setShowBanner] = useState(false);

  useEffect(() => {
    if (initState.overallStatus !== "running") {
      setShowBanner(false);
      return;
    }
    const timer = setTimeout(() => setShowBanner(true), 3_000);
    return () => clearTimeout(timer);
  }, [initState.overallStatus]);

  if (!showBanner) return null;

  return (
    <InitStatePanel
      stages={initState.stages}
      overallStatus={initState.overallStatus}
      errorSummary={initState.errorSummary}
      failedAt={initState.failedAt}
      variant="compact"
    />
  );
}

// ─── UNIVERSE DISCOVERY BANNER (legacy, shown pre-init) ──────────────────────

function DiscoveryBanner() {
  const isInitialized = useEngineStore((s) => s.isInitialized);
  const symbolCount = useEngineStore((s) => s.symbols.size);
  const stage = useEngineStore((s) => s.pollingStatus.stage);
  const initOverall = useEngineStore((s) => s.initState.overallStatus);

  // Hide if init is already showing a panel or if initialized
  if (isInitialized && symbolCount > 0) return null;
  if (initOverall === "failed" || initOverall === "degraded") return null;

  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-muted/20 border-b border-border/30 text-xs data-mono text-muted-foreground">
      <Loader2 size={11} className="animate-spin text-primary" />
      <span>
        {symbolCount > 0
          ? `Discovering ${symbolCount} symbols… (${stage})`
          : "Initializing — Stage 1 (ExchangeInfo) in progress…"}
      </span>
    </div>
  );
}

// ─── VALID TAB IDS ───────────────────────────────────────────────────────────

const VALID_TABS: TabId[] = ["macro", "release", "pressure", "diagnostics"];

function isValidTab(v: unknown): v is TabId {
  return typeof v === "string" && (VALID_TABS as string[]).includes(v);
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────

export function Dashboard() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/" });
  const rawTab = (search as Record<string, unknown>).tab;
  const activeTab: TabId = isValidTab(rawTab) ? rawTab : "macro";

  const pollingStatus = useEngineStore((s) => s.pollingStatus);
  const initState = useEngineStore((s) => s.initState);
  const isInitFailed =
    initState.overallStatus === "failed" ||
    initState.overallStatus === "degraded";

  function handleTabChange(tab: TabId) {
    navigate({ to: "/", search: { tab } as Record<string, string> });
  }

  // Keep polling status updated so age indicator refreshes
  useEffect(() => {
    const id = setInterval(() => {
      useEngineStore.getState().setPollingStatus({});
    }, 5_000);
    return () => clearInterval(id);
  }, []);

  void pollingStatus; // consume to trigger re-render on status change

  function renderTab() {
    switch (activeTab) {
      case "macro":
        return <MacroCoreTab />;
      case "release":
        return <ReleaseTOPTab />;
      case "pressure":
        return <PressureCandidatesTab />;
      case "diagnostics":
        return <DiagnosticsTab />;
      default:
        return <MacroCoreTab />;
    }
  }

  return (
    <Layout activeTab={activeTab} onTabChange={handleTabChange}>
      <div
        data-ocid="global-status-bar"
        className="border-b border-border/20 px-4 py-1.5 bg-background flex items-center justify-between"
      >
        <GlobalPollingStatus />
        <DiscoveryBanner />
      </div>

      {/* ── Init failed: replace content with error panel ── */}
      {isInitFailed ? (
        <InitStatePanel
          stages={initState.stages}
          overallStatus={initState.overallStatus}
          errorSummary={initState.errorSummary}
          failedAt={initState.failedAt}
          variant="full"
          onRetry={restartPolling}
        />
      ) : (
        <>
          {/* ── Init in progress >3s: show compact banner above tabs ── */}
          <InitProgressBanner />
          {renderTab()}
        </>
      )}
    </Layout>
  );
}
