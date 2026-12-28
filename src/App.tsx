import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowUp,
  Database,
  Gauge as GaugeIcon,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { formatBytes, formatShortDate, formatSpeed, formatTime, gaugeApi } from "./api";
import type {
  ActivityEntry,
  AppEntry,
  DailyUsagePoint,
  DataBudgetConfig,
  FirewallMode,
  RuleAction,
  SystemOverview,
} from "./types";

type NavSection = "overview" | "apps" | "budget" | "activity";
type AppFilter = "all" | "running" | "blocked" | "custom";
type AppSort = "default" | "usage" | "speed" | "name";

export default function App() {
  const [section, setSection] = useState<NavSection>("overview");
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
      window.setTimeout(() => setConfirmPanic(false), 4000);
      return;
    }
    try {
      const nextOverview = await gaugeApi.panicReset();
      const [nextApps, nextActivity] = await Promise.all([
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
      setConfirmPanic(false);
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

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#f7f8fa] text-[#556070]">
        <div className="flex items-center gap-2.5 text-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-[#0d7a6f]" />
          <span>Loading Gauge database & scanning Windows apps…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#f7f8fa] text-[#111827]">
      {/* Left Navigation Rail */}
      <aside className="flex w-[228px] shrink-0 flex-col border-r border-[#e2e6ec] bg-[#eff2f5]">
        <div className="flex items-center gap-2.5 px-5 pt-5 pb-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#111827] text-white">
            <GaugeIcon className="h-4 w-4 stroke-[2.2]" />
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight text-[#111827]">Gauge</div>
            <div className="text-[11px] text-[#556070]">Firewall & data control</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-2" aria-label="Primary navigation">
          <NavItem
            icon={<Shield className="h-4 w-4" />}
            label="Overview"
            active={section === "overview"}
            onClick={() => setSection("overview")}
          />
          <NavItem
            icon={<AppWindow className="h-4 w-4" />}
            label="Applications"
            badge={overview ? String(overview.runningApps) : undefined}
            active={section === "apps"}
            onClick={() => setSection("apps")}
          />
          <NavItem
            icon={<SlidersHorizontal className="h-4 w-4" />}
            label="Data budget"
            active={section === "budget"}
            onClick={() => setSection("budget")}
          />
          <NavItem
            icon={<Activity className="h-4 w-4" />}
            label="Activity"
            badge={activity.length > 0 ? String(activity.length) : undefined}
            active={section === "activity"}
            onClick={() => setSection("activity")}
          />
        </nav>

        {/* Compact Live Speed Pill in Sidebar */}
        {overview && (
          <div className="mx-3 mb-2 rounded-lg border border-[#dce1e8] bg-white px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-[#667085]">
              <span>Live throughput</span>
              <span
                className={`inline-flex items-center gap-1 font-medium ${
                  overview.meteringStatus === "activeEtw" ? "text-[#0d7a6f]" : "text-[#b4690e]"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    overview.meteringStatus === "activeEtw" ? "bg-[#0d7a6f]" : "bg-[#b4690e]"
                  }`}
                />
                {overview.meteringStatus === "activeEtw" ? "ETW" : "PC"}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between tabular-nums text-[12px] font-medium text-[#111827]">
              <span className="inline-flex items-center gap-0.5 text-[#0d7a6f]">
                <ArrowDown className="h-3 w-3" />
                {formatSpeed(overview.rateDownBps)}
              </span>
              <span className="inline-flex items-center gap-0.5 text-[#475467]">
                <ArrowUp className="h-3 w-3" />
                {formatSpeed(overview.rateUpBps)}
              </span>
            </div>
          </div>
        )}

        {/* Bottom Protection Controls */}
        <div className="border-t border-[#e2e6ec] p-3.5 space-y-2.5">
          <button
            type="button"
            onClick={handleToggleFirewall}
            className="flex w-full items-center justify-between rounded-lg border border-[#dce1e8] bg-white px-3 py-2.5 text-left transition-colors hover:border-[#c3cbd6]"
          >
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  overview?.firewallEnabled ? "bg-[#0d7a6f]" : "bg-[#b4690e]"
                }`}
              />
              <div>
                <div className="text-[12.5px] font-medium text-[#111827]">
                  {overview?.firewallEnabled ? "Protection active" : "Protection paused"}
                </div>
                <div className="text-[11px] text-[#556070]">
                  {overview?.firewallMode === "allowByDefault"
                    ? "Allow by default"
                    : "Block by default"}
                </div>
              </div>
            </div>
            <span
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                overview?.firewallEnabled ? "bg-[#0d7a6f]" : "bg-[#cbd2dc]"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  overview?.firewallEnabled ? "translate-x-4.5" : "translate-x-1"
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            onClick={handlePanicReset}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[12px] font-medium transition-colors ${
              confirmPanic
                ? "border-[#c42b1c] bg-[#c42b1c] text-white"
                : "border-transparent bg-transparent text-[#556070] hover:border-[#e2e6ec] hover:bg-white hover:text-[#c42b1c]"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{confirmPanic ? "Click again to clear all rules" : "Emergency reset"}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="flex items-center justify-between border-b border-[#e4e8ee] bg-white px-7 py-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[#111827]">
              {section === "overview" && "Overview"}
              {section === "apps" && "Applications"}
              {section === "budget" && "Data budget"}
              {section === "activity" && "Activity"}
            </h1>
            <p className="text-[12.5px] text-[#556070]">
              {section === "overview" &&
                "Live throughput, daily & monthly consumption, and firewall policy across Windows apps."}
              {section === "apps" &&
                "Inspect per-app bandwidth, set daily MB limits, or allow/block individual executables."}
              {section === "budget" &&
                "Track your 7-day data trend and set daily/monthly targets persisted locally in SQLite."}
              {section === "activity" &&
                "Rule edits, budget warnings, and system metering events recorded in this session."}
            </p>
          </div>

          <button
            type="button"
            onClick={handleRefreshProcesses}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6dce4] bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#111827] hover:bg-[#f7f8fa] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>Rescan apps</span>
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-7 py-6">
          {/* Metering / Elevation Status Strip */}
          {overview?.meteringStatus === "elevationRequired" && (
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#f2d6a7] bg-[#fff8eb] px-4 py-2.5 text-[12.5px] text-[#8a4f08]">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  Running without Administrator privileges: live PC-wide speed is active, but
                  per-app Windows ETW metering requires elevation.
                </span>
              </div>
              <button
                type="button"
                onClick={handleRelaunchAsAdmin}
                disabled={elevating}
                className="shrink-0 rounded-md bg-[#111827] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1f2937] disabled:opacity-60"
              >
                {elevating ? "Requesting UAC…" : "Run as Administrator"}
              </button>
            </div>
          )}

          {overview?.meteringStatus === "activeEtw" && overview.engineStage === "preview" && (
            <div className="mb-6 flex items-center justify-between gap-4 rounded-lg border border-[#d5e7e4] bg-[#ebf7f5] px-4 py-2.5 text-[12.5px] text-[#0c5c54]">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  Live per-app Windows ETW metering & SQLite persistence active. WFP packet
                  blocking connects next in Phase 3.
                </span>
              </div>
            </div>
          )}

          {overview?.meteringStatus === "error" && (
            <div className="mb-6 flex items-center gap-2 rounded-lg border border-[#f2d6a7] bg-[#fff8eb] px-4 py-2.5 text-[12.5px] text-[#8a4f08]">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{overview.meteringNote}</span>
            </div>
          )}

          {error && (
            <div className="mb-6 flex items-center gap-2 rounded-lg border border-[#f5c7c2] bg-[#fdeceb] px-4 py-2.5 text-[12.5px] text-[#9e1f14]">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {section === "overview" && overview && (
            <OverviewView
              overview={overview}
              apps={apps}
              onModeChange={handleModeChange}
              onRuleChange={handleRuleChange}
              onOpenApps={() => setSection("apps")}
            />
          )}

          {section === "apps" && (
            <AppsView
              apps={filteredApps}
              totalCount={apps.length}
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
              onClearAppCap={(id) => gaugeApi.setAppDailyCap(id, null).then(() => loadAll())}
            />
          )}

          {section === "activity" && <ActivityView activity={activity} />}
        </div>
      </main>
    </div>
  );
}

function NavItem({
  icon,
  label,
  badge,
  active,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  badge?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
        active
          ? "bg-white text-[#111827] shadow-[0_1px_2px_rgba(16,24,40,0.06)]"
          : "text-[#475467] hover:bg-[#e5eaef]/70 hover:text-[#111827]"
      }`}
    >
      <span className="flex items-center gap-2.5">
        <span className={active ? "text-[#0d7a6f]" : "text-[#667085]"}>{icon}</span>
        <span>{label}</span>
      </span>
      {badge && (
        <span className="tabular-nums rounded-md bg-[#e4e8ee] px-1.5 py-0.5 text-[11px] font-medium text-[#475467]">
          {badge}
        </span>
      )}
    </button>
  );
}

function progressTone(pct: number, warnAt: number): string {
  if (pct >= 100) return "bg-[#c42b1c]";
  if (pct >= warnAt) return "bg-[#b4690e]";
  return "bg-[#0d7a6f]";
}

function OverviewView({
  overview,
  apps,
  onModeChange,
  onRuleChange,
  onOpenApps,
}: {
  overview: SystemOverview;
  apps: AppEntry[];
  onModeChange: (mode: FirewallMode) => void;
  onRuleChange: (id: string, action: RuleAction) => void;
  onOpenApps: () => void;
}) {
  const dailyCapBytes = overview.budget.dailyCapGb * 1024 * 1024 * 1024;
  const dailyPct =
    dailyCapBytes > 0 ? Math.min(100, (overview.totalBytesToday / dailyCapBytes) * 100) : 0;

  const monthlyCapBytes = overview.budget.monthlyCapGb * 1024 * 1024 * 1024;
  const monthlyPct =
    monthlyCapBytes > 0 ? Math.min(100, (overview.totalBytesMonth / monthlyCapBytes) * 100) : 0;

  return (
    <div className="space-y-8">
      {/* Precision Instrument Readout Strip */}
      <section className="grid grid-cols-4 divide-x divide-[#e4e8ee] rounded-xl border border-[#e4e8ee] bg-white">
        <div className="p-4">
          <div className="text-[12px] text-[#556070]">Live throughput</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="tabular-nums text-[22px] font-semibold tracking-tight text-[#0d7a6f]">
              {formatSpeed(overview.rateDownBps)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2 tabular-nums text-[11.5px] text-[#667085]">
            <span>↑ {formatSpeed(overview.rateUpBps)}</span>
            <span>·</span>
            <span>{overview.meteringStatus === "activeEtw" ? "Per-app ETW" : "PC adapter"}</span>
          </div>
        </div>

        <div className="p-4">
          <div className="text-[12px] text-[#556070]">Today's data usage</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="tabular-nums text-[22px] font-semibold tracking-tight text-[#111827]">
              {formatBytes(overview.totalBytesToday)}
            </span>
            <span className="tabular-nums text-[12px] text-[#556070]">
              / {overview.budget.dailyCapGb.toFixed(1)} GB
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#eaedf2]">
            <div
              className={`h-full rounded-full transition-all ${progressTone(dailyPct, overview.budget.warnAtPercent)}`}
              style={{ width: `${Math.max(dailyPct, 0)}%` }}
            />
          </div>
        </div>

        <div className="p-4">
          <div className="text-[12px] text-[#556070]">This month</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="tabular-nums text-[22px] font-semibold tracking-tight text-[#111827]">
              {formatBytes(overview.totalBytesMonth)}
            </span>
            <span className="tabular-nums text-[12px] text-[#556070]">
              / {overview.budget.monthlyCapGb.toFixed(0)} GB
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#eaedf2]">
            <div
              className={`h-full rounded-full transition-all ${progressTone(monthlyPct, overview.budget.warnAtPercent)}`}
              style={{ width: `${Math.max(monthlyPct, 0)}%` }}
            />
          </div>
        </div>

        <MetricCell
          label="Applications"
          value={String(overview.runningApps)}
          accent={overview.blockedApps > 0 ? "danger" : "neutral"}
          detail={`${overview.blockedApps} blocked · ${overview.customRulesCount} custom rule(s)`}
        />
      </section>

      {/* Default Policy Switcher */}
      <section className="space-y-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#111827]">Default firewall policy</h2>
          <p className="text-[12.5px] text-[#556070]">
            Choose how Gauge handles apps that don't have a custom Allow or Block rule yet.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <ModeOption
            title="Allow by default"
            description="Safe starting mode. Apps connect normally unless you explicitly block noisy or data-hungry executables."
            selected={overview.firewallMode === "allowByDefault"}
            onSelect={() => onModeChange("allowByDefault")}
          />
          <ModeOption
            title="Block by default"
            description="Strict allowlist mode (like simplewall). Nothing reaches the internet until you explicitly allow it."
            selected={overview.firewallMode === "blockByDefault"}
            onSelect={() => onModeChange("blockByDefault")}
          />
        </div>
      </section>

      {/* Quick Running Apps Preview */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-[#111827]">Active executables</h2>
            <p className="text-[12.5px] text-[#556070]">
              Sorted by custom rules and today's data usage, grouped cleanly by executable path.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenApps}
            className="text-[12.5px] font-medium text-[#0d7a6f] hover:underline"
          >
            Manage all {apps.length} apps
          </button>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#e4e8ee] bg-white divide-y divide-[#eef1f5]">
          {apps.slice(0, 8).map((app) => {
            const todayTotal = app.downloadBytesToday + app.uploadBytesToday;
            const hasLiveRate = app.rateDownBps > 0 || app.rateUpBps > 0;
            return (
              <div key={app.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        app.isRunning ? "bg-[#0d7a6f]" : "bg-[#cbd2dc]"
                      }`}
                    />
                    <span className="truncate text-[13.5px] font-medium text-[#111827]">
                      {app.name}
                    </span>
                    <span className="text-[12px] text-[#667085]">{app.exeName}</span>
                    {app.processCount > 1 && (
                      <span className="tabular-nums rounded bg-[#f2f4f7] px-1.5 py-0.5 text-[11px] text-[#556070]">
                        {app.processCount} processes
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[11.5px] text-[#8792a2]">{app.exePath}</div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="text-right tabular-nums">
                    <div className="text-[12.5px] font-medium text-[#111827]">
                      {formatBytes(todayTotal)}
                    </div>
                    <div
                      className={`text-[11px] ${
                        hasLiveRate ? "text-[#0d7a6f] font-medium" : "text-[#8792a2]"
                      }`}
                    >
                      {hasLiveRate
                        ? `↓ ${formatSpeed(app.rateDownBps)} · ↑ ${formatSpeed(app.rateUpBps)}`
                        : "Idle"}
                    </div>
                  </div>
                  <StatusPill allowed={app.effectiveAllowed} />
                  <RuleSegment value={app.rule} onChange={(next) => onRuleChange(app.id, next)} />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function AppsView({
  apps,
  totalCount,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  sortBy,
  onSortChange,
  editingCapId,
  capDraft,
  onStartEditCap,
  onCapDraftChange,
  onCancelEditCap,
  onSaveCap,
  onRuleChange,
}: {
  apps: AppEntry[];
  totalCount: number;
  query: string;
  onQueryChange: (val: string) => void;
  filter: AppFilter;
  onFilterChange: (val: AppFilter) => void;
  sortBy: AppSort;
  onSortChange: (val: AppSort) => void;
  editingCapId: string | null;
  capDraft: string;
  onStartEditCap: (app: AppEntry) => void;
  onCapDraftChange: (val: string) => void;
  onCancelEditCap: () => void;
  onSaveCap: (id: string) => void;
  onRuleChange: (id: string, action: RuleAction) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[240px] flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8792a2]" />
          <input
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search by app name or .exe path"
            className="w-full rounded-lg border border-[#d6dce4] bg-white py-2 pl-9 pr-3 text-[13px] text-[#111827] placeholder:text-[#8792a2] focus:border-[#0d7a6f] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Sort applications"
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as AppSort)}
            className="rounded-lg border border-[#dce1e8] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#344054] focus:border-[#0d7a6f] focus:outline-none"
          >
            <option value="default">Sort: Smart default</option>
            <option value="usage">Sort: Most data today</option>
            <option value="speed">Sort: Live speed</option>
            <option value="name">Sort: Name (A–Z)</option>
          </select>

          <div className="inline-flex rounded-lg border border-[#dce1e8] bg-[#eff2f5] p-0.5 text-[12px]">
            {(
              [
                ["all", `All (${totalCount})`],
                ["running", "Running"],
                ["blocked", "Blocked"],
                ["custom", "Custom rules"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => onFilterChange(key)}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                  filter === key
                    ? "bg-white text-[#111827] shadow-[0_1px_2px_rgba(16,24,40,0.06)]"
                    : "text-[#556070] hover:text-[#111827]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-[#e4e8ee] bg-white">
        <div className="grid grid-cols-[minmax(0,1fr)_128px_124px_124px_88px_184px] items-center gap-3 border-b border-[#e4e8ee] bg-[#fafbfc] px-4 py-2.5 text-[12px] font-medium text-[#556070]">
          <span>Application</span>
          <span>Live speed</span>
          <span>Today</span>
          <span>Daily cap</span>
          <span>Status</span>
          <span className="text-right">Rule</span>
        </div>

        {apps.length === 0 ? (
          <div className="px-4 py-12 text-center text-[13px] text-[#556070]">
            No applications match this filter.
          </div>
        ) : (
          <div className="divide-y divide-[#eef1f5]">
            {apps.map((app) => {
              const todayTotal = app.downloadBytesToday + app.uploadBytesToday;
              const capBytes = app.dailyCapMb ? app.dailyCapMb * 1024 * 1024 : 0;
              const capPct = capBytes > 0 ? Math.min(100, (todayTotal / capBytes) * 100) : 0;
              const hasRate = app.rateDownBps > 0 || app.rateUpBps > 0;

              return (
                <div
                  key={app.id}
                  className="grid grid-cols-[minmax(0,1fr)_128px_124px_124px_88px_184px] items-center gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          app.isRunning ? "bg-[#0d7a6f]" : "bg-[#cbd2dc]"
                        }`}
                      />
                      <span className="truncate text-[13.5px] font-medium text-[#111827]">
                        {app.name}
                      </span>
                      <span className="truncate text-[12px] text-[#667085]">{app.exeName}</span>
                      {app.processCount > 1 && (
                        <span className="tabular-nums shrink-0 rounded bg-[#f2f4f7] px-1.5 py-0.5 text-[11px] text-[#556070]">
                          {app.processCount}
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-0.5 truncate text-[11.5px] text-[#8792a2]"
                      title={app.exePath}
                    >
                      {app.exePath}
                    </div>
                  </div>

                  {/* Live Speed */}
                  <div className="tabular-nums text-[12px]">
                    {hasRate ? (
                      <>
                        <div className="font-medium text-[#0d7a6f]">
                          ↓ {formatSpeed(app.rateDownBps)}
                        </div>
                        <div className="text-[11px] text-[#667085]">
                          ↑ {formatSpeed(app.rateUpBps)}
                        </div>
                      </>
                    ) : (
                      <span className="text-[#8792a2]">—</span>
                    )}
                  </div>

                  {/* Today's Total */}
                  <div className="tabular-nums">
                    <div className="text-[12.5px] font-medium text-[#111827]">
                      {formatBytes(todayTotal)}
                    </div>
                    {todayTotal > 0 && (
                      <div className="text-[11px] text-[#8792a2]">
                        ↓ {formatBytes(app.downloadBytesToday)} · ↑{" "}
                        {formatBytes(app.uploadBytesToday)}
                      </div>
                    )}
                  </div>

                  {/* Per-app Daily Cap */}
                  <div>
                    {editingCapId === app.id ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          value={capDraft}
                          onChange={(e) => onCapDraftChange(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") onSaveCap(app.id);
                            if (e.key === "Escape") onCancelEditCap();
                          }}
                          placeholder="MB"
                          autoFocus
                          className="tabular-nums w-16 rounded border border-[#0d7a6f] px-1.5 py-1 text-[12px] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => onSaveCap(app.id)}
                          className="rounded bg-[#0d7a6f] px-2 py-1 text-[11px] font-medium text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <div>
                        <button
                          type="button"
                          onClick={() => onStartEditCap(app)}
                          className="tabular-nums rounded-md border border-transparent px-2 py-1 text-[12px] text-[#475467] hover:border-[#dce1e8] hover:bg-[#f7f8fa]"
                        >
                          {app.dailyCapMb ? `${app.dailyCapMb} MB/day` : "No limit"}
                        </button>
                        {capBytes > 0 && (
                          <div className="mt-1 ml-2 h-1 w-20 overflow-hidden rounded-full bg-[#eaedf2]">
                            <div
                              className={`h-full rounded-full ${progressTone(capPct, 80)}`}
                              style={{ width: `${capPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div>
                    <StatusPill allowed={app.effectiveAllowed} />
                  </div>

                  <div className="flex justify-end">
                    <RuleSegment value={app.rule} onChange={(next) => onRuleChange(app.id, next)} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function BudgetView({
  overview,
  draft,
  history,
  cappedApps,
  savedNote,
  onDraftChange,
  onSave,
  onClearAppCap,
}: {
  overview: SystemOverview;
  draft: DataBudgetConfig;
  history: DailyUsagePoint[];
  cappedApps: AppEntry[];
  savedNote: boolean;
  onDraftChange: (next: DataBudgetConfig) => void;
  onSave: () => void;
  onClearAppCap: (id: string) => void;
}) {
  const dailyCapBytes = overview.budget.dailyCapGb * 1024 * 1024 * 1024;
  const maxPointBytes = Math.max(
    dailyCapBytes * 0.25,
    ...history.map((p) => p.downloadBytes + p.uploadBytes),
    1024 * 1024,
  );
  const weekTotal = history.reduce((sum, p) => sum + p.downloadBytes + p.uploadBytes, 0);

  return (
    <div className="max-w-3xl space-y-8">
      {/* 7-Day Consumption History Chart */}
      <section className="rounded-xl border border-[#e4e8ee] bg-white p-5 space-y-4">
        <div className="flex items-baseline justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-[#111827]">Last 7 days</h2>
            <p className="text-[12.5px] text-[#556070]">
              Total tracked consumption across all Windows executables.
            </p>
          </div>
          <div className="text-right tabular-nums">
            <div className="text-[15px] font-semibold text-[#111827]">
              {formatBytes(weekTotal)}
            </div>
            <div className="text-[11px] text-[#667085]">7-day total</div>
          </div>
        </div>

        <div className="grid grid-cols-7 items-end gap-3 pt-2 h-36">
          {history.map((point) => {
            const total = point.downloadBytes + point.uploadBytes;
            const heightPct = total > 0 ? Math.max(6, (total / maxPointBytes) * 100) : 2;
            const downShare = total > 0 ? (point.downloadBytes / total) * 100 : 100;
            const overCap = dailyCapBytes > 0 && total >= dailyCapBytes;

            return (
              <div
                key={point.date}
                className="flex h-full flex-col items-center justify-end gap-1.5"
                title={`${point.date}: ↓ ${formatBytes(point.downloadBytes)} · ↑ ${formatBytes(point.uploadBytes)}`}
              >
                <span className="tabular-nums text-[10.5px] text-[#667085]">
                  {total > 0 ? formatBytes(total) : "0"}
                </span>
                <div className="flex w-full flex-1 items-end justify-center">
                  <div
                    className={`flex w-9 flex-col justify-end overflow-hidden rounded-t-md transition-all ${
                      total === 0 ? "bg-[#eaedf2]" : overCap ? "bg-[#c42b1c]" : "bg-[#0d7a6f]"
                    }`}
                    style={{ height: `${Math.min(100, heightPct)}%` }}
                  >
                    {total > 0 && (
                      <div
                        className="w-full bg-[#64b5ac]"
                        style={{ height: `${Math.max(0, 100 - downShare)}%` }}
                      />
                    )}
                  </div>
                </div>
                <span className="text-[11px] text-[#556070]">{formatShortDate(point.date)}</span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-[#eef1f5] pt-3 text-[11.5px] text-[#667085]">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[#0d7a6f]" />
              Download
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-[#64b5ac]" />
              Upload
            </span>
          </div>
          {overview.dbPath && (
            <span className="inline-flex items-center gap-1.5 truncate max-w-sm" title={overview.dbPath}>
              <Database className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{overview.dbPath}</span>
            </span>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-[#e4e8ee] bg-white p-5 space-y-5">
        <div>
          <h2 className="text-[14px] font-semibold text-[#111827]">PC data allowance</h2>
          <p className="text-[12.5px] text-[#556070]">
            Tell Gauge how much data you want to spend per day and per month. All limits persist
            locally across reboots.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-4">
          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#344054]">Daily cap (GB)</span>
            <input
              type="number"
              step="0.5"
              min="0.1"
              value={draft.dailyCapGb}
              onChange={(e) =>
                onDraftChange({ ...draft, dailyCapGb: Number.parseFloat(e.target.value) || 0.1 })
              }
              className="tabular-nums w-full rounded-lg border border-[#d6dce4] px-3 py-2 text-[13px] focus:border-[#0d7a6f] focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#344054]">Monthly cap (GB)</span>
            <input
              type="number"
              step="5"
              min="1"
              value={draft.monthlyCapGb}
              onChange={(e) =>
                onDraftChange({ ...draft, monthlyCapGb: Number.parseFloat(e.target.value) || 1 })
              }
              className="tabular-nums w-full rounded-lg border border-[#d6dce4] px-3 py-2 text-[13px] focus:border-[#0d7a6f] focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#344054]">Warn at (%)</span>
            <input
              type="number"
              min="10"
              max="100"
              value={draft.warnAtPercent}
              onChange={(e) =>
                onDraftChange({
                  ...draft,
                  warnAtPercent: Math.min(
                    100,
                    Math.max(10, Number.parseInt(e.target.value, 10) || 80),
                  ),
                })
              }
              className="tabular-nums w-full rounded-lg border border-[#d6dce4] px-3 py-2 text-[13px] focus:border-[#0d7a6f] focus:outline-none"
            />
          </label>
        </div>

        <label className="flex items-start gap-3 rounded-lg border border-[#e4e8ee] bg-[#fafbfc] p-3.5 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.autoBlockOnCap}
            onChange={(e) => onDraftChange({ ...draft, autoBlockOnCap: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-[#cbd2dc] accent-[#0d7a6f]"
          />
          <div>
            <div className="text-[13px] font-medium text-[#111827]">
              Auto-block apps that exceed their daily cap
            </div>
            <div className="text-[12px] text-[#556070]">
              When enabled, any app that crosses its daily MB budget is paused automatically until
              midnight or until you override it (WFP enforcement activates in Phase 3).
            </div>
          </div>
        </label>

        <div className="flex items-center justify-between pt-1">
          <span className="text-[12px] text-[#556070]">
            Currently active: {overview.budget.dailyCapGb.toFixed(1)} GB/day,{" "}
            {overview.budget.monthlyCapGb.toFixed(0)} GB/month
          </span>
          <div className="flex items-center gap-3">
            {savedNote && (
              <span className="text-[12px] font-medium text-[#0d7a6f]">Budget saved</span>
            )}
            <button
              type="button"
              onClick={onSave}
              className="rounded-lg bg-[#111827] px-4 py-2 text-[12.5px] font-medium text-white hover:bg-[#1f2937]"
            >
              Save budget
            </button>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#111827]">Per-app daily caps</h2>
          <p className="text-[12.5px] text-[#556070]">
            Set individual MB caps from the Applications view to rein in updaters, browsers, or game
            launchers.
          </p>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#e4e8ee] bg-white divide-y divide-[#eef1f5]">
          {cappedApps.length === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-[#556070]">
              No per-app limits configured yet. Open Applications and click "No limit" on any row.
            </div>
          ) : (
            cappedApps.map((app) => {
              const todayTotal = app.downloadBytesToday + app.uploadBytesToday;
              return (
                <div key={app.id} className="flex items-center justify-between px-4 py-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-[#111827]">{app.name}</div>
                    <div className="text-[12px] text-[#667085]">
                      {app.exeName} · {formatBytes(todayTotal)} used today
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums rounded-md bg-[#ebf7f5] px-2.5 py-1 text-[12px] font-medium text-[#0d7a6f]">
                      {app.dailyCapMb} MB/day
                    </span>
                    <button
                      type="button"
                      onClick={() => onClearAppCap(app.id)}
                      className="text-[12px] text-[#556070] hover:text-[#c42b1c]"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}

function ActivityView({ activity }: { activity: ActivityEntry[] }) {
  return (
    <div className="max-w-3xl overflow-hidden rounded-xl border border-[#e4e8ee] bg-white divide-y divide-[#eef1f5]">
      {activity.length === 0 ? (
        <div className="px-4 py-12 text-center text-[13px] text-[#556070]">
          No activity recorded yet.
        </div>
      ) : (
        activity.map((item) => (
          <div
            key={item.id}
            className={`flex items-center justify-between gap-4 px-4 py-3 ${
              item.kind === "alert" ? "bg-[#fffaf0]" : ""
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-[#111827]">{item.subject}</span>
                {item.kind === "alert" && (
                  <span className="rounded bg-[#fde7c2] px-1.5 py-0.5 text-[10.5px] font-medium text-[#8a4f08]">
                    Alert
                  </span>
                )}
              </div>
              <div className="text-[12.5px] text-[#556070]">{item.detail}</div>
            </div>
            <span className="tabular-nums shrink-0 text-[12px] text-[#8792a2]">
              {formatTime(item.timestampMs)}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  detail,
  accent = "neutral",
}: {
  label: string;
  value: string;
  detail: string;
  accent?: "neutral" | "good" | "danger";
}) {
  const valueColor =
    accent === "good"
      ? "text-[#0d7a6f]"
      : accent === "danger"
        ? "text-[#c42b1c]"
        : "text-[#111827]";

  return (
    <div className="p-4">
      <div className="text-[12px] text-[#556070]">{label}</div>
      <div className={`tabular-nums mt-1 text-[24px] font-semibold tracking-tight ${valueColor}`}>
        {value}
      </div>
      <div className="mt-1 text-[11.5px] text-[#8792a2]">{detail}</div>
    </div>
  );
}

function ModeOption({
  title,
  description,
  selected,
  onSelect,
}: {
  title: string;
  description: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`rounded-xl border p-4 text-left transition-colors ${
        selected
          ? "border-[#0d7a6f] bg-[#f4fbfa]"
          : "border-[#e4e8ee] bg-white hover:border-[#c6ced9]"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[13.5px] font-semibold text-[#111827]">{title}</span>
        <span
          className={`flex h-4 w-4 items-center justify-center rounded-full border ${
            selected ? "border-[#0d7a6f] bg-[#0d7a6f]" : "border-[#cbd2dc]"
          }`}
        >
          {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
        </span>
      </div>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#556070]">{description}</p>
    </button>
  );
}

function StatusPill({ allowed }: { allowed: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11.5px] font-medium ${
        allowed ? "bg-[#ebf7f5] text-[#0d7a6f]" : "bg-[#fdeceb] text-[#c42b1c]"
      }`}
    >
      {allowed ? "Allowed" : "Blocked"}
    </span>
  );
}

function RuleSegment({
  value,
  onChange,
}: {
  value: RuleAction;
  onChange: (next: RuleAction) => void;
}) {
  const options: { key: RuleAction; label: string }[] = [
    { key: "inherit", label: "Auto" },
    { key: "allow", label: "Allow" },
    { key: "block", label: "Block" },
  ];

  return (
    <div className="inline-flex rounded-lg border border-[#dce1e8] bg-[#f2f4f7] p-0.5 text-[11.5px]">
      {options.map((opt) => {
        const active = value === opt.key;
        let activeClass = "bg-white text-[#111827] shadow-[0_1px_2px_rgba(16,24,40,0.08)]";
        if (active && opt.key === "allow") {
          activeClass = "bg-[#0d7a6f] text-white";
        } else if (active && opt.key === "block") {
          activeClass = "bg-[#c42b1c] text-white";
        }
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChange(opt.key)}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              active ? activeClass : "text-[#556070] hover:text-[#111827]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
