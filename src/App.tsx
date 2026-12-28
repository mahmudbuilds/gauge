import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Moon, RefreshCw, RotateCcw, Sun, X } from "lucide-react";
import { formatSpeed, gaugeApi } from "./api";
import { LogoGauge } from "./components/instruments";
import { Segmented, Switch } from "./components/ui";
import { pageTransition, themeTransition, usePointerEffects } from "./lib/motion";
import type {
  ActivityEntry,
  AppEntry,
  DailyUsagePoint,
  DataBudgetConfig,
  FirewallMode,
  RuleAction,
  SystemOverview,
} from "./types";
import { ActivityView } from "./views/ActivityView";
import { AppsView } from "./views/AppsView";
import { BudgetView } from "./views/BudgetView";
import { OverviewView } from "./views/OverviewView";

export type Theme = "dark" | "light";
export type AppFilter = "all" | "running" | "blocked" | "custom";
export type AppSort = "default" | "usage" | "speed" | "name";
export interface TrafficSample {
  t: number;
  down: number;
  up: number;
}

type NavSection = "overview" | "apps" | "budget" | "activity";

const SECTIONS: readonly { key: NavSection; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "apps", label: "Applications" },
  { key: "budget", label: "Data budget" },
  { key: "activity", label: "Activity" },
];

/** A little over the 60 seconds the waveform shows. */
const MAX_SAMPLES = 64;

export default function App() {
  const [section, setSection] = useState<NavSection>("overview");
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );
  const [samples, setSamples] = useState<TrafficSample[]>([]);
  const scrollerRef = useRef<HTMLElement>(null);
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [history, setHistory] = useState<DailyUsagePoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [elevating, setElevating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Apps view controls
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AppFilter>("all");
  const [sortBy, setSortBy] = useState<AppSort>("default");
  const [editingCapId, setEditingCapId] = useState<string | null>(null);
  const [capDraft, setCapDraft] = useState("");

  // Budget form state
  const [budgetDraft, setBudgetDraft] = useState<DataBudgetConfig | null>(null);
  const [budgetSavedNote, setBudgetSavedNote] = useState(false);

  // Two-step confirmation for emergency reset
  const [confirmPanic, setConfirmPanic] = useState(false);
  const panicTimer = useRef(0);

  usePointerEffects();

  const goTo = (next: NavSection) => {
    if (next === section) return;
    const order = (key: NavSection) => SECTIONS.findIndex((item) => item.key === key);
    pageTransition(order(next) > order(section) ? 1 : -1, () => {
      setSection(next);
      scrollerRef.current?.scrollTo(0, 0);
    });
  };

  const toggleTheme = (origin: Element) => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    themeTransition(origin, () => {
      document.documentElement.dataset.theme = next;
      setTheme(next);
    });
    try {
      localStorage.setItem("gauge:theme", next);
    } catch {
      // Storage can be unavailable; the theme still applies for this session.
    }
  };

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const [nextOverview, nextApps, nextActivity, nextHistory] = await Promise.all([
        gaugeApi.getOverview(),
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
        gaugeApi.getDailyHistory(7),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
      setHistory(nextHistory);
      setBudgetDraft(nextOverview.budget);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Subscribe to real-time 1-second traffic ticks pushed from Rust over Tauri events.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void gaugeApi
      .onTrafficTick((tick) => {
        if (cancelled) return;
        setOverview(tick.overview);
        setApps(tick.apps);
        setSamples((prev) => [
          ...prev.slice(-(MAX_SAMPLES - 1)),
          { t: Date.now(), down: tick.overview.rateDownBps, up: tick.overview.rateUpBps },
        ]);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Safe to ignore when previewed outside Tauri WebView.
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Refresh history & activity when switching into those sections so they are always up to date.
  useEffect(() => {
    if (section === "budget") {
      void gaugeApi.getDailyHistory(7).then(setHistory).catch(() => {});
    } else if (section === "activity") {
      void gaugeApi.listActivity().then(setActivity).catch(() => {});
    }
  }, [section]);

  const handleRefreshProcesses = async () => {
    setRefreshing(true);
    try {
      const nextApps = await gaugeApi.refreshApps();
      const [nextOverview, nextActivity] = await Promise.all([
        gaugeApi.getOverview(),
        gaugeApi.listActivity(),
      ]);
      setApps(nextApps);
      setOverview(nextOverview);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleRelaunchAsAdmin = async () => {
    setElevating(true);
    setError(null);
    try {
      await gaugeApi.relaunchAsAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setElevating(false);
    }
  };

  const handleToggleFirewall = async () => {
    if (!overview) return;
    try {
      const nextOverview = await gaugeApi.setFirewallEnabled(!overview.firewallEnabled);
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleModeChange = async (mode: FirewallMode) => {
    try {
      const nextOverview = await gaugeApi.setFirewallMode(mode);
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRuleChange = async (appId: string, action: RuleAction) => {
    try {
      await gaugeApi.setAppRule(appId, action);
      const [nextOverview, nextApps, nextActivity] = await Promise.all([
        gaugeApi.getOverview(),
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveCap = async (appId: string) => {
    const trimmed = capDraft.trim();
    const parsed = trimmed === "" ? null : Number.parseInt(trimmed, 10);
    if (trimmed !== "" && (Number.isNaN(parsed) || (parsed !== null && parsed <= 0))) {
      return;
    }
    try {
      await gaugeApi.setAppDailyCap(appId, parsed);
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setApps(nextApps);
      setActivity(nextActivity);
      setEditingCapId(null);
      setCapDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClearCap = async (appId: string) => {
    try {
      await gaugeApi.setAppDailyCap(appId, null);
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setApps(nextApps);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveBudget = async () => {
    if (!budgetDraft) return;
    try {
      const nextOverview = await gaugeApi.updateBudget(budgetDraft);
      const nextActivity = await gaugeApi.listActivity();
      setOverview(nextOverview);
      setBudgetDraft(nextOverview.budget);
      setActivity(nextActivity);
      setBudgetSavedNote(true);
      window.setTimeout(() => setBudgetSavedNote(false), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePanicReset = async () => {
    if (!confirmPanic) {
      setConfirmPanic(true);
      panicTimer.current = window.setTimeout(() => setConfirmPanic(false), 4000);
      return;
    }
    window.clearTimeout(panicTimer.current);
    setConfirmPanic(false);
    try {
      const nextOverview = await gaugeApi.panicReset();
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredApps = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = apps.filter((app) => {
      if (filter === "running" && !app.isRunning) return false;
      if (filter === "blocked" && app.effectiveAllowed) return false;
      if (filter === "custom" && app.rule === "inherit") return false;
      if (!needle) return true;
      return (
        app.name.toLowerCase().includes(needle) ||
        app.exeName.toLowerCase().includes(needle) ||
        app.exePath.toLowerCase().includes(needle)
      );
    });

    if (sortBy === "default") return filtered;

    return [...filtered].sort((a, b) => {
      if (sortBy === "usage") {
        const aTotal = a.downloadBytesToday + a.uploadBytesToday;
        const bTotal = b.downloadBytesToday + b.uploadBytesToday;
        return bTotal - aTotal || a.name.localeCompare(b.name);
      }
      if (sortBy === "speed") {
        const aRate = a.rateDownBps + a.rateUpBps;
        const bRate = b.rateDownBps + b.rateUpBps;
        return bRate - aRate || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [apps, filter, query, sortBy]);

  const cappedApps = useMemo(() => apps.filter((app) => app.dailyCapMb !== null), [apps]);

  // Keep today's bar in the 7-day chart live with the latest tick.
  const liveHistory = useMemo(() => {
    if (history.length === 0 || !overview) return history;
    const totalDown = apps.reduce((sum, a) => sum + a.downloadBytesToday, 0);
    const totalUp = apps.reduce((sum, a) => sum + a.uploadBytesToday, 0);
    if (totalDown === 0 && totalUp === 0) return history;
    const next = [...history];
    const last = next[next.length - 1];
    next[next.length - 1] = {
      ...last,
      downloadBytes: Math.max(last.downloadBytes, totalDown),
      uploadBytes: Math.max(last.uploadBytes, totalUp),
    };
    return next;
  }, [history, apps, overview]);

  if (loading) return <BootScreen />;

  const perApp = overview?.meteringStatus === "activeEtw";

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <header className="z-10 grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2.5">
          <LogoGauge bps={(overview?.rateDownBps ?? 0) + (overview?.rateUpBps ?? 0)} />
          <span className="text-[17px] font-semibold tracking-[-0.03em]">Gauge</span>
        </div>

        <Segmented label="Sections" nav options={SECTIONS} value={section} onChange={goTo} />

        <div className="flex items-center justify-end gap-2">
          <Switch
            checked={overview?.firewallEnabled ?? false}
            onChange={handleToggleFirewall}
            disabled={!overview}
            className="mr-1.5 disabled:opacity-50"
          >
            <span className="text-[13px] font-medium whitespace-nowrap">
              <span className="sr-only min-[1060px]:not-sr-only">Protection </span>
              <span key={String(overview?.firewallEnabled)} className="swap inline-block max-[1059px]:first-letter:uppercase">
                {overview?.firewallEnabled ? "active" : "paused"}
              </span>
            </span>
          </Switch>
          <button
            type="button"
            className="btn btn-icon"
            onClick={handleRefreshProcesses}
            disabled={refreshing}
            aria-label="Rescan apps"
            title="Rescan apps"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={(e) => toggleTheme(e.currentTarget)}
            aria-label={theme === "dark" ? "Switch to white theme" : "Switch to black theme"}
            title={theme === "dark" ? "White theme" : "Black theme"}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main ref={scrollerRef} className="page flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto max-w-[1280px] px-5 pt-5 pb-12">
          {error && (
            <Notice solid>
              <span className="min-w-0 flex-1 select-text">{error}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setError(null)}>
                <X className="h-4 w-4" />
              </button>
            </Notice>
          )}

          {overview?.meteringStatus === "elevationRequired" && (
            <Notice>
              <span className="min-w-0 flex-1">
                Showing PC-wide speed only. Per-app metering needs Administrator rights.
              </span>
              <button
                type="button"
                className="btn btn-solid btn-sm"
                onClick={handleRelaunchAsAdmin}
                disabled={elevating}
              >
                {elevating ? "Waiting for Windows…" : "Run as Administrator"}
              </button>
            </Notice>
          )}

          {overview?.meteringStatus === "error" && (
            <Notice>
              <span className="select-text">{overview.meteringNote}</span>
            </Notice>
          )}

          {!overview && (
            <div className="rise flex flex-col items-center gap-5 py-32 text-center">
              <h1 className="text-[30px] font-medium tracking-[-0.03em]">
                Gauge couldn't reach its engine
              </h1>
              <button type="button" className="btn btn-solid" onClick={() => void loadAll()}>
                Try again
              </button>
            </div>
          )}

          {section === "overview" && overview && (
            <OverviewView
              overview={overview}
              apps={apps}
              samples={samples}
              theme={theme}
              onModeChange={handleModeChange}
              onRuleChange={handleRuleChange}
              onOpenApps={() => goTo("apps")}
            />
          )}

          {section === "apps" && overview && (
            <AppsView
              apps={filteredApps}
              query={query}
              onQueryChange={setQuery}
              filter={filter}
              onFilterChange={setFilter}
              sortBy={sortBy}
              onSortChange={setSortBy}
              editingCapId={editingCapId}
              capDraft={capDraft}
              onStartEditCap={(app) => {
                setEditingCapId(app.id);
                setCapDraft(app.dailyCapMb ? String(app.dailyCapMb) : "");
              }}
              onCapDraftChange={setCapDraft}
              onCancelEditCap={() => {
                setEditingCapId(null);
                setCapDraft("");
              }}
              onSaveCap={handleSaveCap}
              onRuleChange={handleRuleChange}
            />
          )}

          {section === "budget" && overview && budgetDraft && (
            <BudgetView
              overview={overview}
              draft={budgetDraft}
              history={liveHistory}
              cappedApps={cappedApps}
              savedNote={budgetSavedNote}
              onDraftChange={setBudgetDraft}
              onSave={handleSaveBudget}
              onClearAppCap={handleClearCap}
            />
          )}

          {section === "activity" && overview && <ActivityView activity={activity} />}
        </div>
      </main>

      {overview && (
        <footer className="flex h-12 shrink-0 items-center gap-5 border-t border-line px-5 text-[12.5px] text-mute">
          <span className="flex shrink-0 items-center gap-4 font-mono text-[12px] text-ink">
            <span className="flex min-w-[88px] items-center gap-1.5">
              <ArrowDown className="h-3.5 w-3.5" aria-label="Download" />
              {formatSpeed(overview.rateDownBps)}
            </span>
            <span className="flex min-w-[88px] items-center gap-1.5">
              <ArrowUp className="h-3.5 w-3.5" aria-label="Upload" />
              {formatSpeed(overview.rateUpBps)}
            </span>
          </span>
          <span className="min-w-0 flex-1 truncate">
            {perApp ? "Per-app metering" : "PC-wide metering"}
            {overview.engineStage === "preview" &&
              ". Preview build: rules are saved, but traffic isn't blocked yet."}
          </span>
          <button
            type="button"
            className={`btn btn-sm ${confirmPanic ? "btn-solid" : ""}`}
            onClick={handlePanicReset}
          >
            {confirmPanic && (
              <span className="drain absolute inset-x-0 bottom-0 h-[3px] origin-left animate-[drain_4s_linear_forwards] bg-current" />
            )}
            <span
              key={String(confirmPanic)}
              className="swap flex items-center gap-1.5"
              aria-live="polite"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {confirmPanic ? "Click again to clear all rules" : "Emergency reset"}
            </span>
          </button>
        </footer>
      )}
    </div>
  );
}

function Notice({ children, solid = false }: { children: ReactNode; solid?: boolean }) {
  return (
    <div
      role={solid ? "alert" : "status"}
      className={`rise mb-4 flex min-h-12 items-center gap-4 rounded-2xl px-5 py-2.5 text-[13px] ${
        solid ? "bg-ink text-bg" : "border border-line-strong"
      }`}
    >
      {children}
    </div>
  );
}

function BootScreen() {
  const ticks = 36;
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-6" role="status">
      <svg viewBox="0 0 100 100" className="h-24 w-24" aria-hidden="true">
        {Array.from({ length: ticks }, (_, i) => (
          <line
            key={i}
            x1="50"
            x2="50"
            y1="5"
            y2="15"
            stroke="var(--ink)"
            strokeWidth="2"
            strokeLinecap="round"
            transform={`rotate(${(i / ticks) * 360} 50 50)`}
            style={{ animation: `boot-tick 1.4s ${(i / ticks) * 1.4 - 1.4}s linear infinite` }}
          />
        ))}
      </svg>
      <span className="text-[13px] text-mute">Scanning Windows apps</span>
    </div>
  );
}
