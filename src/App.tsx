import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { formatSpeed, gaugeApi } from "./api";
import { AppSheet } from "./components/AppSheet";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { KeepAlive } from "./components/KeepAlive";
import { LogoGauge } from "./components/instruments";
import { Onboarding, dailyShare, type SetupChoices } from "./components/Onboarding";
import { Tray, type Toast } from "./components/Tray";
import { IconContext, Segmented, Switch } from "./components/ui";
import { flippedRule, isOnline, isWindowsApp, usedToday, type AccessPolicy } from "./lib/apps";
import { themeTransition, usePointerEffects } from "./lib/motion";
import { useNativeWindow, useStable } from "./lib/native";
import { useAppIcons } from "./lib/useAppIcons";
import type {
  ActivityEntry,
  AppEntry,
  DailyUsagePoint,
  DataBudgetConfig,
  DataSaverPreset,
  PendingAppPrompt,
  RuleAction,
  SpeedTestProgress,
  SystemOverview,
} from "./types";
import { ActivityView } from "./views/ActivityView";
import { AppsView } from "./views/AppsView";
import { BudgetView } from "./views/BudgetView";
import { HomeView } from "./views/HomeView";
import { SettingsView, type NewAppPolicy } from "./views/SettingsView";

export type Theme = "dark" | "light";
export type AppGroup = "yours" | "windows" | "offline";
export type AppSort = "usage" | "speed" | "name";
export interface TrafficSample {
  t: number;
  down: number;
  up: number;
}

type NavSection = "home" | "apps" | "limits" | "history" | "settings";

const SECTIONS: readonly { key: NavSection; label: string }[] = [
  { key: "home", label: "Home" },
  { key: "apps", label: "Apps" },
  { key: "limits", label: "Limits" },
  { key: "history", label: "History" },
  { key: "settings", label: "Settings" },
];

/** A little over the 60 seconds the waveform shows. */
const MAX_SAMPLES = 64;
const TOAST_MS = 6000;
/** A gap this long means Gauge was in the tray, so the old line no longer connects. */
const GAP_MS = 5000;
/** Data savers that suit a phone hotspot without stopping security updates. */
const HOTSPOT_PRESETS = ["cloud-sync", "game-launchers"];
const NO_SAMPLES: TrafficSample[] = [];

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const RULE_TOAST: Record<RuleAction, string> = {
  inherit: "follows your settings for new apps",
  allow: "is always allowed online",
  block: "is now offline",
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

const NO_POLICY: AccessPolicy = {
  firewallMode: "allowByDefault",
  budget: { monthlyCapGb: 1, dailyCapGb: 1, warnAtPercent: 80, autoBlockOnCap: false },
};

type Overlay = "app" | "palette" | null;

export default function App() {
  const [section, setSection] = useState<NavSection>("home");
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
  const [group, setGroup] = useState<AppGroup>("yours");
  const [sortBy, setSortBy] = useState<AppSort>("usage");

  // Budget form state
  const [budgetDraft, setBudgetDraft] = useState<DataBudgetConfig | null>(null);
  const [budgetSavedNote, setBudgetSavedNote] = useState(false);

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

  const changeTheme = (next: Theme) => {
    if (next === theme) return;
    // Grow from what was clicked, or from the middle when it came from the keyboard.
    const origin = document.querySelector("main button:hover") ?? document.documentElement;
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

  const settingUp = overview?.onboardingDone === false;

  useNativeWindow(settingUp ? {} : {
    k: () => setOverlay((now) => (now === "palette" ? null : "palette")),
    f: () => {
      setOverlay(null);
      goTo("apps");
      // Wait for the view (and any closing dialog) before moving focus.
      window.setTimeout(() => document.getElementById("app-search")?.focus(), 0);
    },
    ",": () => {
      setOverlay(null);
      goTo("settings");
    },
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
          ...(t - (prev[prev.length - 1]?.t ?? t) > GAP_MS ? [] : prev.slice(-(MAX_SAMPLES - 1))),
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
    if (section === "limits") {
      void gaugeApi.getDailyHistory(7).then(setHistory).catch(() => {});
    } else if (section === "history") {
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

  const handleToggleInternet = useStable((appId: string) => {
    const app = apps.find((item) => item.id === appId);
    if (app && overview) void handleRuleChange(appId, flippedRule(app, overview));
  });

  const handleSetCap = (appId: string, mb: number | null) =>
    run(() => gaugeApi.setAppDailyCap(appId, mb));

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
        `${preset.name} ${block ? "turned off" : "back online"}`,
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
      notify("Backup saved to your Downloads folder");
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
        `Loaded ${result.importedRules} app choices and ${result.importedCaps} app limits${
          result.budgetUpdated ? ", and your data limits" : ""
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

  const handlePolicyChange = (policy: NewAppPolicy) =>
    void run(async () => {
      await gaugeApi.setPromptNewApps(policy !== "allow");
      await gaugeApi.setFirewallMode(policy === "block" ? "blockByDefault" : "allowByDefault");
      if (policy === "allow") setPrompts([]);
    });

  const handleToggleTray = () =>
    void run(() => gaugeApi.setCloseToTray(!(overview?.closeToTray ?? true)));

  const handleReset = async () => {
    if (await run(gaugeApi.panicReset)) {
      setPrompts([]);
      notify("Everything can connect again. Protection is off.");
    }
  };

  const handleFinishSetup = async (choices: SetupChoices, elevate: boolean) => {
    if (!overview) return;
    setElevating(elevate);
    const saved = await run(async () => {
      if (choices.monthlyGb !== overview.budget.monthlyCapGb) {
        const next = await gaugeApi.updateBudget({
          ...overview.budget,
          monthlyCapGb: choices.monthlyGb,
          dailyCapGb: dailyShare(choices.monthlyGb),
        });
        setBudgetDraft(next.budget);
      }
      if (choices.tellMe !== overview.promptNewApps) await gaugeApi.setPromptNewApps(choices.tellMe);
      if (choices.closeToTray !== overview.closeToTray) await gaugeApi.setCloseToTray(choices.closeToTray);
      if (choices.hotspot) {
        for (const id of HOTSPOT_PRESETS) await gaugeApi.applyPreset(id, true);
      }
      await gaugeApi.setOnboardingDone(true);
    });
    if (saved && elevate) await handleRelaunchAsAdmin();
    else setElevating(false);
  };

  const groups = useMemo(() => {
    const offline = overview ? apps.filter((app) => !isOnline(app, overview)) : [];
    return {
      yours: apps.filter((app) => !isWindowsApp(app)),
      windows: apps.filter(isWindowsApp),
      offline,
    };
  }, [apps, overview]);

  const visibleApps = useMemo(() => {
    const needle = query.trim().toLowerCase();
    // Searching looks everywhere, so nobody has to know which group an app is in.
    const pool = needle
      ? apps.filter((app) => `${app.name}\n${app.exePath}`.toLowerCase().includes(needle))
      : groups[group];
    const rank: Record<AppSort, (app: AppEntry) => number> = {
      usage: usedToday,
      speed: (app) => app.rateDownBps + app.rateUpBps,
      name: () => 0,
    };
    const score = rank[sortBy];
    return [...pool].sort(
      (a, b) =>
        score(b) - score(a) ||
        (sortBy === "name" ? 0 : Number(b.isRunning) - Number(a.isRunning)) ||
        a.name.localeCompare(b.name),
    );
  }, [apps, groups, group, query, sortBy]);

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
  if (overview && settingUp) {
    return (
      <Onboarding
        overview={overview}
        busy={elevating}
        error={error}
        onFinish={handleFinishSetup}
        onSkip={() => void run(() => gaugeApi.setOnboardingDone(true))}
      />
    );
  }

  const perApp = overview?.meteringStatus === "activeEtw";
  const enforcing = overview?.engineStage === "activeWfp";
  const protection = !overview?.firewallEnabled ? "paused" : enforcing ? "active" : "needs permission";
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
      run: () => changeTheme(theme === "dark" ? "light" : "dark"),
    },
    { id: "quit", label: "Quit Gauge", run: () => void gaugeApi.quit() },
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
                Gauge can't block apps or measure each one's data yet. Windows needs you to run it
                as Administrator.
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
            <KeepAlive active={section === "home"}>
              <HomeView
                overview={overview}
                apps={apps}
                samples={samples}
                theme={theme}
                speedTest={speedTest}
                onStartSpeedTest={handleStartSpeedTest}
                onCancelSpeedTest={handleCancelSpeedTest}
                onToggleInternet={handleToggleInternet}
                onOpenApps={() => goTo("apps")}
                onOpenLimits={() => goTo("limits")}
                onOpenApp={openApp}
              />
            </KeepAlive>
          )}

          {overview && (
            <KeepAlive active={section === "apps"}>
              <AppsView
                apps={visibleApps}
                counts={{
                  yours: groups.yours.length,
                  windows: groups.windows.length,
                  offline: groups.offline.length,
                }}
                policy={overview}
                query={query}
                onQueryChange={setQuery}
                group={group}
                onGroupChange={setGroup}
                sortBy={sortBy}
                onSortChange={setSortBy}
                onToggleInternet={handleToggleInternet}
                onOpenApp={openApp}
                onRescan={handleRefreshProcesses}
                rescanning={refreshing}
              />
            </KeepAlive>
          )}

          {overview && budgetDraft && (
            <KeepAlive active={section === "limits"}>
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
            <KeepAlive active={section === "history"}>
              <ActivityView activity={activity} />
            </KeepAlive>
          )}

          {overview && (
            <KeepAlive active={section === "settings"}>
              <SettingsView
                overview={overview}
                theme={theme}
                undecidedRunning={apps.filter((app) => app.isRunning && app.rule === "inherit").length}
                onToggleProtection={handleToggleFirewall}
                onPolicyChange={handlePolicyChange}
                onToggleTray={handleToggleTray}
                onThemeChange={changeTheme}
                onExport={handleExport}
                onImport={handleImport}
                onShowSetup={() => void run(() => gaugeApi.setOnboardingDone(false))}
                onReset={handleReset}
                onQuit={() => void gaugeApi.quit()}
              />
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
                ? groups.offline.length === 0
                  ? "Every app can connect"
                  : `${groups.offline.length} ${groups.offline.length === 1 ? "app is" : "apps are"} offline`
                : "Protection paused, everything can connect"
              : "Your choices are saved but not applied yet"}
          </span>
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
        policy={overview ?? NO_POLICY}
        open={overlay === "app" && detailApp !== null}
        samples={(detailId && appSamples.current.get(detailId)) || NO_SAMPLES}
        theme={theme}
        perApp={perApp}
        onClose={() => closeOverlay("app")}
        onRuleChange={handleRuleChange}
        onSetCap={handleSetCap}
        onReveal={handleReveal}
      />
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
