import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Moon, RotateCcw, Search, Settings2, Sun, X } from "lucide-react";
import { formatSpeed, gaugeApi } from "./api";
import { AppSheet } from "./components/AppSheet";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { KeepAlive } from "./components/KeepAlive";
import { LogoGauge } from "./components/instruments";
import { SettingsSheet } from "./components/SettingsSheet";
import { Tray, type Toast } from "./components/Tray";
import { IconContext, Segmented, Switch } from "./components/ui";
import { themeTransition, usePointerEffects } from "./lib/motion";
import { useNativeWindow, useStable } from "./lib/native";
import { useAppIcons } from "./lib/useAppIcons";
import type {
  ActivityEntry,
  AppEntry,
  DailyUsagePoint,
  DataBudgetConfig,
  DataSaverPreset,
  FirewallMode,
  PendingAppPrompt,
  RuleAction,
  SpeedTestProgress,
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
const TOAST_MS = 6000;
const NO_SAMPLES: TrafficSample[] = [];

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const RULE_TOAST: Record<RuleAction, string> = {
  inherit: "follows the default policy",
  allow: "is always allowed",
  block: "is blocked",
};

/** Reuse the previous object for apps that didn't change, so memoised rows can skip. */
function mergeApps(prev: AppEntry[], next: AppEntry[]): AppEntry[] {
  const known = new Map(prev.map((app) => [app.id, app]));
  return next.map((app) => {
    const old = known.get(app.id);
    const same =
      old && (Object.keys(app) as (keyof AppEntry)[]).every((key) => old[key] === app[key]);
    return same ? old : app;
  });
}

type Overlay = "app" | "settings" | "palette" | null;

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
  const themeButton = useRef<HTMLButtonElement>(null);

  const [presets, setPresets] = useState<DataSaverPreset[]>([]);
  const [prompts, setPrompts] = useState<PendingAppPrompt[]>([]);
  const [speedTest, setSpeedTest] = useState<SpeedTestProgress | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextToastId = useRef(1);
  const [overlay, setOverlay] = useState<Overlay>(null);
  // Outlives `overlay` so the sheet keeps its content while sliding out.
  const [detailId, setDetailId] = useState<string | null>(null);
  const appSamples = useRef(new Map<string, TrafficSample[]>());
  const icons = useAppIcons(apps);

  usePointerEffects();

  const closeOverlay = (which: Overlay) => setOverlay((now) => (now === which ? null : now));
  const openApp = useCallback((id: string) => {
    setDetailId(id);
    setOverlay("app");
  }, []);

  const dismissToast = (id: number) => setToasts((prev) => prev.filter((toast) => toast.id !== id));
  const notify = (text: string, undo?: () => void) => {
    const id = nextToastId.current++;
    setToasts((prev) => [...prev.slice(-2), { id, text, undo }]);
    window.setTimeout(() => dismissToast(id), TOAST_MS);
  };

  const goTo = useStable((next: NavSection) => {
    if (next === section) return;
    setSection(next);
    scrollerRef.current?.scrollTo(0, 0);
  });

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
      setApps((prev) => mergeApps(prev, nextApps));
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

  // Optional engine features: stay hidden when the engine doesn't have them.
  useEffect(() => {
    void gaugeApi.listPresets().then(setPresets).catch(() => {});
    void gaugeApi.listPendingPrompts().then(setPrompts).catch(() => {});

    const subscription = gaugeApi.onNewApp((prompt) =>
      setPrompts((prev) => [...prev.filter((p) => p.appId !== prompt.appId), prompt]),
    );
    const speedSub = gaugeApi.onSpeedTest(setSpeedTest);
    subscription.catch(() => {});
    speedSub.catch(() => {});
    return () => {
      void subscription.then((unlisten) => unlisten()).catch(() => {});
      void speedSub.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  // The window has opened: from here on, navigation is instant.
  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => delete document.documentElement.dataset.intro, 1100);
    return () => window.clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    // Older engines can't recolour the title bar; that's fine.
    void gaugeApi.setWindowTheme(theme).catch(() => {});
  }, [theme]);

  useNativeWindow({
    k: () => setOverlay((now) => (now === "palette" ? null : "palette")),
    f: () => {
      setOverlay(null);
      goTo("apps");
      // Wait for the view (and any closing dialog) before moving focus.
      window.setTimeout(() => document.getElementById("app-search")?.focus(), 0);
    },
    ",": () => setOverlay("settings"),
    ...Object.fromEntries(
      SECTIONS.map(({ key }, i) => [
        String(i + 1),
        () => {
          setOverlay(null);
          goTo(key);
        },
      ]),
    ),
  });

  // Subscribe to real-time 1-second traffic ticks pushed from Rust over Tauri events.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void gaugeApi
      .onTrafficTick((tick) => {
        if (cancelled) return;
        setOverview(tick.overview);
        setApps((prev) => mergeApps(prev, tick.apps));
        const t = Date.now();
        setSamples((prev) => [
          ...prev.slice(-(MAX_SAMPLES - 1)),
          { t, down: tick.overview.rateDownBps, up: tick.overview.rateUpBps },
        ]);
        // Per-app history, kept only for apps with traffic in the window.
        const histories = appSamples.current;
        for (const app of tick.apps) {
          const past = histories.get(app.id);
          if (!past && app.rateDownBps === 0 && app.rateUpBps === 0) continue;
          const next = [
            ...(past ?? []).slice(-(MAX_SAMPLES - 1)),
            { t, down: app.rateDownBps, up: app.rateUpBps },
          ];
          if (next.some((s) => s.down > 0 || s.up > 0)) histories.set(app.id, next);
          else histories.delete(app.id);
        }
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

  /** Run an engine command, then pull the state it may have changed. */
  const run = async (command: () => Promise<unknown>): Promise<boolean> => {
    try {
      await command();
      const [nextOverview, nextApps, nextActivity] = await Promise.all([
        gaugeApi.getOverview(),
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps((prev) => mergeApps(prev, nextApps));
      setActivity(nextActivity);
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    }
  };

  const handleRefreshProcesses = async () => {
    setRefreshing(true);
    await run(gaugeApi.refreshApps);
    setRefreshing(false);
  };

  const handleRelaunchAsAdmin = async () => {
    setElevating(true);
    setError(null);
    try {
      await gaugeApi.relaunchAsAdmin();
    } catch (err) {
      setError(messageOf(err));
      setElevating(false);
    }
  };

  const handleToggleFirewall = () => {
    if (overview) void run(() => gaugeApi.setFirewallEnabled(!overview.firewallEnabled));
  };

  const handleModeChange = (mode: FirewallMode) => void run(() => gaugeApi.setFirewallMode(mode));

  const handleRuleChange = useStable(async (appId: string, action: RuleAction) => {
    const app = apps.find((item) => item.id === appId);
    if (!app || app.rule === action) return;
    if (await run(() => gaugeApi.setAppRule(appId, action))) {
      notify(
        `${app.name} ${RULE_TOAST[action]}`,
        () => void run(() => gaugeApi.setAppRule(appId, app.rule)),
      );
    }
  });

  const handleSetCap = (appId: string, mb: number | null) =>
    run(() => gaugeApi.setAppDailyCap(appId, mb));

  const handleSaveCap = useStable(async (appId: string) => {
    const trimmed = capDraft.trim();
    const parsed = trimmed === "" ? null : Number.parseInt(trimmed, 10);
    if (parsed !== null && !(parsed > 0)) return;
    if (await handleSetCap(appId, parsed)) {
      setEditingCapId(null);
      setCapDraft("");
    }
  });

  const startEditCap = useStable((app: AppEntry) => {
    setEditingCapId(app.id);
    setCapDraft(app.dailyCapMb ? String(app.dailyCapMb) : "");
  });

  const cancelEditCap = useStable(() => {
    setEditingCapId(null);
    setCapDraft("");
  });

  const handleStartSpeedTest = async () => {
    setError(null);
    try {
      await gaugeApi.startSpeedTest(5);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const handleCancelSpeedTest = async () => {
    try {
      await gaugeApi.cancelSpeedTest();
    } catch {
      // Ignore if test already stopped.
    }
  };

  const handleTogglePreset = async (
    preset: DataSaverPreset,
    matches: AppEntry[],
    block: boolean,
  ) => {
    // The engine clears every matching rule when a preset goes off, including
    // ones set by hand, so remember them all for Undo.
    const before = matches.map(({ id, rule }) => ({ id, rule }));
    if (await run(() => gaugeApi.applyPreset(preset.id, block))) {
      notify(
        `${preset.name} ${block ? "blocked" : "unblocked"}`,
        () =>
          void run(async () => {
            for (const { id, rule } of before) await gaugeApi.setAppRule(id, rule);
          }),
      );
    }
  };

  const handleResolvePrompt = async (appId: string, action: RuleAction) => {
    if (await run(() => gaugeApi.resolveAppPrompt(appId, action))) {
      setPrompts((prev) => prev.filter((prompt) => prompt.appId !== appId));
    }
  };

  const handleTogglePrompts = async () => {
    const enabled = !overview?.promptNewApps;
    if ((await run(() => gaugeApi.setPromptNewApps(enabled))) && !enabled) setPrompts([]);
  };

  const handleExport = async () => {
    try {
      const url = URL.createObjectURL(
        new Blob([await gaugeApi.exportConfig()], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `gauge-config-${new Date().toLocaleDateString("sv")}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      notify("Config exported");
    } catch (err) {
      setError(messageOf(err));
    }
    setOverlay(null);
  };

  const handleImport = async (file: File) => {
    try {
      const result = await gaugeApi.importConfig(await file.text());
      await loadAll();
      notify(
        `Imported ${result.importedRules} rules and ${result.importedCaps} caps${
          result.budgetUpdated ? ", and updated the budget" : ""
        }`,
      );
    } catch (err) {
      setError(`Couldn't import ${file.name}. ${messageOf(err)}`);
    }
    setOverlay(null);
  };

  const handleReveal = async (path: string) => {
    try {
      await gaugeApi.revealInFolder(path);
    } catch (err) {
      setError(`Couldn't open that folder. ${messageOf(err)}`);
      setOverlay(null);
    }
  };

  const handleSaveBudget = async () => {
    if (!budgetDraft) return;
    if (
      await run(async () => {
        const next = await gaugeApi.updateBudget(budgetDraft);
        setBudgetDraft(next.budget);
      })
    ) {
      setBudgetSavedNote(true);
      window.setTimeout(() => setBudgetSavedNote(false), 2200);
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
    await run(gaugeApi.panicReset);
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
  const enforcing = overview?.engineStage === "activeWfp";
  const protection = !overview?.firewallEnabled ? "paused" : enforcing ? "active" : "not enforced";
  const detailApp = apps.find((app) => app.id === detailId) ?? null;

  const commands: Command[] = [
    ...SECTIONS.map(({ key, label }) => ({ id: key, label: `Go to ${label}`, run: () => goTo(key) })),
    {
      id: "protection",
      label: overview?.firewallEnabled ? "Pause protection" : "Resume protection",
      run: handleToggleFirewall,
    },
    { id: "rescan", label: "Rescan apps", run: () => void handleRefreshProcesses() },
    {
      id: "theme",
      label: theme === "dark" ? "Switch to white theme" : "Switch to black theme",
      run: () => themeButton.current && toggleTheme(themeButton.current),
    },
    { id: "settings", label: "Open settings", run: () => setOverlay("settings") },
  ];

  return (
    <IconContext value={icons}>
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
              <span key={protection} className="swap inline-block max-[1059px]:first-letter:uppercase">
                {protection}
              </span>
            </span>
          </Switch>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setOverlay("palette")}
            aria-label="Search apps and actions"
            title="Search (Ctrl+K)"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setOverlay("settings")}
            disabled={!overview}
            aria-label="Settings"
            title="Settings"
          >
            <Settings2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            ref={themeButton}
            onClick={(e) => toggleTheme(e.currentTarget)}
            aria-label={theme === "dark" ? "Switch to white theme" : "Switch to black theme"}
            title={theme === "dark" ? "White theme" : "Black theme"}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main ref={scrollerRef} className="flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto max-w-[1280px] px-5 pt-5 pb-12">
          {error && (
            <Notice solid>
              <span className="min-w-0 flex-1 select-text">{error}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setError(null)}>
                <X className="h-4 w-4" />
              </button>
            </Notice>
          )}

          {(overview?.meteringStatus === "elevationRequired" ||
            (overview && overview.engineStage !== "activeWfp")) && (
            <Notice>
              <span className="min-w-0 flex-1">
                Protection is not enforced yet. Gauge needs Administrator rights to block apps with
                Windows Filtering Platform and measure per-app traffic.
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

          {overview && (
            <KeepAlive active={section === "overview"}>
            <OverviewView
              overview={overview}
              apps={apps}
              samples={samples}
              theme={theme}
              speedTest={speedTest}
              onStartSpeedTest={handleStartSpeedTest}
              onCancelSpeedTest={handleCancelSpeedTest}
              onModeChange={handleModeChange}
              onRuleChange={handleRuleChange}
              onOpenApps={() => goTo("apps")}
              onOpenApp={openApp}
            />
            </KeepAlive>
          )}

          {overview && (
            <KeepAlive active={section === "apps"}>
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
              onStartEditCap={startEditCap}
              onCapDraftChange={setCapDraft}
              onCancelEditCap={cancelEditCap}
              onSaveCap={handleSaveCap}
              onRuleChange={handleRuleChange}
              onOpenApp={openApp}
              onRescan={handleRefreshProcesses}
              rescanning={refreshing}
            />
            </KeepAlive>
          )}

          {overview && budgetDraft && (
            <KeepAlive active={section === "budget"}>
            <BudgetView
              overview={overview}
              draft={budgetDraft}
              history={liveHistory}
              cappedApps={cappedApps}
              savedNote={budgetSavedNote}
              onDraftChange={setBudgetDraft}
              onSave={handleSaveBudget}
              onClearAppCap={(id) => void handleSetCap(id, null)}
              apps={apps}
              presets={presets}
              onTogglePreset={handleTogglePreset}
              onOpenApp={openApp}
            />
            </KeepAlive>
          )}

          {overview && (
            <KeepAlive active={section === "activity"}>
              <ActivityView activity={activity} />
            </KeepAlive>
          )}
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
            {enforcing
              ? overview.firewallEnabled
                ? `Blocking on, ${overview.activeWfpFilters} Windows ${
                    overview.activeWfpFilters === 1 ? "filter" : "filters"
                  } installed`
                : "Protection paused, everything can connect"
              : overview.meteringStatus === "elevationRequired"
                ? "Rules are saved but not enforced"
                : overview.firewallNote}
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

      <Tray
        prompts={prompts}
        toasts={toasts}
        onResolve={handleResolvePrompt}
        onDismissToast={dismissToast}
      />
      <AppSheet
        app={detailApp}
        open={overlay === "app" && detailApp !== null}
        samples={(detailId && appSamples.current.get(detailId)) || NO_SAMPLES}
        theme={theme}
        perApp={perApp}
        onClose={() => closeOverlay("app")}
        onRuleChange={handleRuleChange}
        onSetCap={handleSetCap}
        onReveal={handleReveal}
      />
      {overview && (
        <SettingsSheet
          overview={overview}
          open={overlay === "settings"}
          onClose={() => closeOverlay("settings")}
          onTogglePrompts={handleTogglePrompts}
          onExport={handleExport}
          onImport={handleImport}
        />
      )}
      <CommandPalette
        open={overlay === "palette"}
        onClose={() => closeOverlay("palette")}
        commands={commands}
        apps={apps}
        onOpenApp={openApp}
      />
    </div>
    </IconContext>
  );
}

function Notice({ children, solid = false }: { children: ReactNode; solid?: boolean }) {
  return (
    <div
      role={solid ? "alert" : "status"}
      className={`mb-4 flex min-h-12 items-center gap-4 rounded-2xl px-5 py-2.5 text-[13px] ${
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
