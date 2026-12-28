import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AppWindow,
  Gauge as GaugeIcon,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { formatBytes, formatTime, gaugeApi } from "./api";
import type {
  ActivityEntry,
  AppEntry,
  DataBudgetConfig,
  FirewallMode,
  RuleAction,
  SystemOverview,
} from "./types";

type NavSection = "overview" | "apps" | "budget" | "activity";
type AppFilter = "all" | "running" | "blocked" | "custom";

export default function App() {
  const [section, setSection] = useState<NavSection>("overview");
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Apps view controls
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AppFilter>("all");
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
      const [nextOverview, nextApps, nextActivity] = await Promise.all([
        gaugeApi.getOverview(),
        gaugeApi.listApps(),
        gaugeApi.listActivity(),
      ]);
      setOverview(nextOverview);
      setApps(nextApps);
      setActivity(nextActivity);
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
    return apps.filter((app) => {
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
  }, [apps, filter, query]);

  const cappedApps = useMemo(
    () => apps.filter((app) => app.dailyCapMb !== null),
    [apps],
  );

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#f7f8fa] text-[#556070]">
        <div className="flex items-center gap-2.5 text-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-[#0d7a6f]" />
          <span>Scanning running Windows applications…</span>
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
                "Live status of your Windows applications, firewall policy, and daily data allowance."}
              {section === "apps" &&
                "Allow, block, or set daily MB limits for individual executables on this PC."}
              {section === "budget" &&
                "Set daily and monthly consumption targets so background apps never burn through your data."}
              {section === "activity" &&
                "Every rule change, mode switch, and budget edit recorded during this session."}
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
          {/* Phase 1 Educational Notice */}
          {overview?.engineStage === "preview" && (
            <div className="mb-6 flex items-center justify-between gap-4 rounded-lg border border-[#d5e7e4] bg-[#ebf7f5] px-4 py-2.5 text-[12.5px] text-[#0c5c54]">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  Phase 1 scaffold active: listing real Windows processes via Rust. Live ETW byte
                  counting connects in Phase 2 and WFP packet filtering connects in Phase 3.
                </span>
              </div>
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

  return (
    <div className="space-y-8">
      {/* Precision Instrument Readout Strip */}
      <section className="grid grid-cols-4 divide-x divide-[#e4e8ee] rounded-xl border border-[#e4e8ee] bg-white">
        <MetricCell
          label="Running apps"
          value={String(overview.runningApps)}
          detail={`${overview.totalApps} unique executables seen`}
        />
        <MetricCell
          label="Blocked right now"
          value={String(overview.blockedApps)}
          accent={overview.blockedApps > 0 ? "danger" : "neutral"}
          detail={`${overview.customRulesCount} custom rule(s) set`}
        />
        <MetricCell
          label="Allowed right now"
          value={String(overview.allowedApps)}
          accent="good"
          detail={overview.firewallEnabled ? "Policy enforced" : "Firewall paused"}
        />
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
              className="h-full rounded-full bg-[#0d7a6f] transition-all"
              style={{ width: `${Math.max(dailyPct, 0)}%` }}
            />
          </div>
        </div>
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
              Grouped by executable path so multi-process apps share one clean rule.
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
          {apps.slice(0, 8).map((app) => (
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

              <div className="flex items-center gap-3 shrink-0">
                <StatusPill allowed={app.effectiveAllowed} />
                <RuleSegment value={app.rule} onChange={(next) => onRuleChange(app.id, next)} />
              </div>
            </div>
          ))}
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
        <div className="relative min-w-[260px] flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8792a2]" />
          <input
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search by app name or .exe path"
            className="w-full rounded-lg border border-[#d6dce4] bg-white py-2 pl-9 pr-3 text-[13px] text-[#111827] placeholder:text-[#8792a2] focus:border-[#0d7a6f] focus:outline-none"
          />
        </div>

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

      <div className="overflow-hidden rounded-xl border border-[#e4e8ee] bg-white">
        <div className="grid grid-cols-[minmax(0,1fr)_140px_96px_190px] items-center gap-3 border-b border-[#e4e8ee] bg-[#fafbfc] px-4 py-2.5 text-[12px] font-medium text-[#556070]">
          <span>Application</span>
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
            {apps.map((app) => (
              <div
                key={app.id}
                className="grid grid-cols-[minmax(0,1fr)_140px_96px_190px] items-center gap-3 px-4 py-3"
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
                  <div className="mt-0.5 truncate text-[11.5px] text-[#8792a2]" title={app.exePath}>
                    {app.exePath}
                  </div>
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
                    <button
                      type="button"
                      onClick={() => onStartEditCap(app)}
                      className="tabular-nums rounded-md border border-transparent px-2 py-1 text-[12px] text-[#475467] hover:border-[#dce1e8] hover:bg-[#f7f8fa]"
                    >
                      {app.dailyCapMb ? `${app.dailyCapMb} MB/day` : "No limit"}
                    </button>
                  )}
                </div>

                <div>
                  <StatusPill allowed={app.effectiveAllowed} />
                </div>

                <div className="flex justify-end">
                  <RuleSegment value={app.rule} onChange={(next) => onRuleChange(app.id, next)} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function BudgetView({
  overview,
  draft,
  cappedApps,
  savedNote,
  onDraftChange,
  onSave,
  onClearAppCap,
}: {
  overview: SystemOverview;
  draft: DataBudgetConfig;
  cappedApps: AppEntry[];
  savedNote: boolean;
  onDraftChange: (next: DataBudgetConfig) => void;
  onSave: () => void;
  onClearAppCap: (id: string) => void;
}) {
  return (
    <div className="max-w-2xl space-y-8">
      <section className="rounded-xl border border-[#e4e8ee] bg-white p-5 space-y-5">
        <div>
          <h2 className="text-[14px] font-semibold text-[#111827]">PC data allowance</h2>
          <p className="text-[12.5px] text-[#556070]">
            Tell Gauge how much data you want to spend per day and per month. In Phase 2, live ETW
            counters will measure every app against these limits.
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
                  warnAtPercent: Math.min(100, Math.max(10, Number.parseInt(e.target.value, 10) || 80)),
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
              midnight or until you override it.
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
            cappedApps.map((app) => (
              <div key={app.id} className="flex items-center justify-between px-4 py-3">
                <div>
                  <div className="text-[13.5px] font-medium text-[#111827]">{app.name}</div>
                  <div className="text-[12px] text-[#667085]">{app.exeName}</div>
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
            ))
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
          <div key={item.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[#111827]">{item.subject}</div>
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
