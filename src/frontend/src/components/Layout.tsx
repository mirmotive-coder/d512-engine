// ─── D512 LAYOUT ─────────────────────────────────────────────────────────────
// Dark terminal header with polling status, tab nav, live clock.

import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  Radio,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  restartPolling,
  startPolling,
  stopPolling,
} from "../lib/polling-engine";
import { useEngineStore } from "../store/engine";

// ─── TYPES ───────────────────────────────────────────────────────────────────

type TabId = "macro" | "release" | "pressure" | "diagnostics";

interface Tab {
  id: TabId;
  label: string;
}

const TABS: Tab[] = [
  { id: "macro", label: "Macro Core (BTC, ETH, BNB, SOL)" },
  { id: "release", label: "Release TOP (ranked symbols)" },
  { id: "pressure", label: "Pressure Candidates" },
  { id: "diagnostics", label: "Diagnostics" },
];

// ─── LIVE CLOCK ──────────────────────────────────────────────────────────────

function LiveClock() {
  const [time, setTime] = useState(() => new Date().toISOString());

  useEffect(() => {
    const id = setInterval(() => setTime(new Date().toISOString()), 1000);
    return () => clearInterval(id);
  }, []);

  const [date, rawTime] = time.split("T");
  const utcTime = `${rawTime.slice(0, 8)} UTC`;

  return (
    <div className="data-mono text-muted-foreground text-xs flex items-center gap-2">
      <Clock size={12} className="opacity-60" />
      <span>
        {date} | {utcTime}
      </span>
    </div>
  );
}

// ─── POLLING STATUS BADGE ────────────────────────────────────────────────────

function PollingStatusBadge() {
  const status = useEngineStore((s) => s.pollingStatus);
  const initState = useEngineStore((s) => s.initState);
  const { stage, nextRefreshIn, isRunning, errorMessage } = status;

  if (!isRunning) {
    return (
      <div className="flex items-center gap-1.5 text-muted-foreground text-xs data-mono">
        <div className="health-dot health-failed" />
        <span>OFFLINE</span>
      </div>
    );
  }

  // Init failed / degraded
  if (
    initState.overallStatus === "failed" ||
    initState.overallStatus === "degraded"
  ) {
    return (
      <div className="flex items-center gap-1.5 text-destructive text-xs data-mono">
        <XCircle size={12} />
        <span className="truncate max-w-48">
          INIT FAILED —{" "}
          {initState.errorSummary?.slice(0, 40) ?? "unknown error"}
        </span>
      </div>
    );
  }

  // Init complete
  if (initState.overallStatus === "complete" || errorMessage) {
    if (errorMessage) {
      return (
        <div className="flex items-center gap-1.5 text-destructive text-xs data-mono">
          <AlertCircle size={12} />
          <span className="truncate max-w-32">{errorMessage}</span>
        </div>
      );
    }
  }

  // Init running — show which stage
  if (initState.overallStatus === "running") {
    const activeStage = initState.stages.find(
      (s) => s.status === "in_progress",
    );
    return (
      <div
        className="flex items-center gap-2 text-xs data-mono"
        data-ocid="polling-status"
      >
        <Loader2 size={12} className="animate-spin text-primary" />
        <span className="text-muted-foreground">
          INIT S{activeStage?.stageNum ?? "?"}…
        </span>
        {activeStage && (
          <span className="text-primary/70 truncate max-w-40 hidden lg:block">
            {activeStage.label.split("—")[0].trim()}
          </span>
        )}
      </div>
    );
  }

  // Normal polling
  const isActive = stage !== "IDLE";

  if (initState.overallStatus === "complete") {
    return (
      <div className="flex items-center gap-2 text-xs data-mono text-muted-foreground">
        <CheckCircle2 size={11} className="text-green-400" />
        <span className="text-green-400 hidden lg:inline">INIT OK</span>
        <span className="text-muted-foreground/40 hidden lg:inline">·</span>
        {isActive ? (
          <Loader2 size={12} className="animate-spin text-primary" />
        ) : (
          <div className="health-dot health-ready" />
        )}
        <span>
          {isActive
            ? `${stage}…`
            : nextRefreshIn !== null
              ? `REFRESH IN ${nextRefreshIn}s`
              : "IDLE"}
        </span>
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-2 text-xs data-mono"
      data-ocid="polling-status"
    >
      {isActive ? (
        <Loader2 size={12} className="animate-spin text-primary" />
      ) : (
        <div className="health-dot health-ready" />
      )}
      <span className="text-muted-foreground">
        {isActive
          ? `${stage}…`
          : nextRefreshIn !== null
            ? `REFRESHING IN ${nextRefreshIn}s`
            : "IDLE"}
      </span>
    </div>
  );
}

// ─── TAB NAV ─────────────────────────────────────────────────────────────────

interface TabNavProps {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
}

function TabNav({ activeTab, onTabChange }: TabNavProps) {
  return (
    <nav
      className="flex border-b border-border bg-background"
      role="tablist"
      data-ocid="tab-nav"
    >
      {TABS.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <button
            type="button"
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onTabChange(tab.id)}
            className={[
              "px-5 py-3 text-xs font-medium uppercase tracking-wider transition-colors duration-150 border-b-2 -mb-px cursor-pointer",
              isActive
                ? "border-primary text-foreground bg-card"
                : "border-transparent text-muted-foreground hover:text-foreground hover:bg-card/50",
            ].join(" ")}
            data-ocid={`tab-${tab.id}`}
          >
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}

// ─── LAYOUT ──────────────────────────────────────────────────────────────────

interface LayoutProps {
  children: ReactNode;
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
}

export function Layout({ children, activeTab, onTabChange }: LayoutProps) {
  const isInitialized = useEngineStore((s) => s.isInitialized);
  const symbolCount = useEngineStore((s) => s.symbols.size);

  useEffect(() => {
    startPolling();
    return () => stopPolling();
  }, []);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Header */}
      <header
        className="bg-card border-b border-border shadow-card-dark flex items-center justify-between px-4 py-2.5 sticky top-0 z-50"
        data-ocid="header"
      >
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Radio size={16} className="text-primary animate-pulse-urgent" />
            <h1 className="font-display text-base font-semibold tracking-tight text-foreground">
              D512
            </h1>
            <span className="text-muted-foreground text-xs font-mono">
              Binance Futures
            </span>
          </div>
          {isInitialized && symbolCount > 0 && (
            <div className="hidden sm:flex items-center gap-1.5 text-xs data-mono text-muted-foreground border border-border rounded px-2 py-0.5">
              <Activity size={10} />
              <span>{symbolCount} symbols</span>
            </div>
          )}
        </div>

        {/* Center — polling status */}
        <div className="hidden md:flex items-center gap-4">
          <PollingStatusBadge />
        </div>

        {/* Right — clock + info */}
        <div className="flex items-center gap-4">
          <LiveClock />
          <button
            type="button"
            onClick={() => restartPolling()}
            className="p-1.5 rounded hover:bg-muted/40 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="Force refresh / restart init"
            data-ocid="refresh-btn"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="p-1.5 rounded hover:bg-muted/40 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="Engine info"
            data-ocid="info-btn"
          >
            <Info size={14} />
          </button>
        </div>
      </header>

      {/* Tab Navigation */}
      <TabNav activeTab={activeTab} onTabChange={onTabChange} />

      {/* Content */}
      <main
        className="flex-1 bg-background overflow-auto"
        data-ocid="main-content"
      >
        {children}
      </main>

      {/* Footer */}
      <footer className="bg-card border-t border-border px-4 py-2 flex items-center justify-between">
        <div className="text-xs data-mono text-muted-foreground">
          D512 · Full-Universe Release Engine · Real data only
        </div>
        <div className="text-xs text-muted-foreground">
          © {new Date().getFullYear()}.{" "}
          <a
            href={`https://caffeine.ai?utm_source=caffeine-footer&utm_medium=referral&utm_content=${encodeURIComponent(
              typeof window !== "undefined" ? window.location.hostname : "",
            )}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground transition-colors"
          >
            Built with love using caffeine.ai
          </a>
        </div>
      </footer>
    </div>
  );
}

export type { TabId };
export { TABS };
