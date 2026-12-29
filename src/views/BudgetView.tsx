import { Check } from "lucide-react";
import { formatBytes, formatShortDate } from "../api";
import { AppIdentity, NumberField, Roll, Switch, stagger } from "../components/ui";
import { isOnline } from "../lib/apps";
import type { AppEntry, DailyUsagePoint, DataBudgetConfig, DataSaverPreset, SystemOverview } from "../types";

const GB = 1024 ** 3;

export function BudgetView({
  overview,
  draft,
  history,
  cappedApps,
  savedNote,
  onDraftChange,
  onSave,
  onClearAppCap,
  apps,
  presets,
  onTogglePreset,
  onOpenApp,
}: {
  overview: SystemOverview;
  draft: DataBudgetConfig;
  history: DailyUsagePoint[];
  cappedApps: AppEntry[];
  savedNote: boolean;
  onDraftChange: (next: DataBudgetConfig) => void;
  onSave: () => void;
  onClearAppCap: (id: string) => void;
  apps: AppEntry[];
  presets: DataSaverPreset[];
  onTogglePreset: (preset: DataSaverPreset, matches: AppEntry[], block: boolean) => void;
  onOpenApp: (id: string) => void;
}) {
  const saved = overview.budget;
  const dirty =
    draft.dailyCapGb !== saved.dailyCapGb ||
    draft.monthlyCapGb !== saved.monthlyCapGb ||
    draft.warnAtPercent !== saved.warnAtPercent ||
    draft.autoBlockOnCap !== saved.autoBlockOnCap;

  return (
    <div>
      <h1 className="rise mb-6 px-1 text-[44px] leading-none font-medium tracking-[-0.04em]">
        Limits
      </h1>

      <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-4">
        <WeekChart history={history} dailyCapBytes={saved.dailyCapGb * GB} />

        <section className="panel panel-glow rise flex flex-col px-5 pt-2 pb-5" style={stagger(2)}>
          <div className="divide-y divide-line">
            <NumberField
              label="Daily limit"
              unit="GB"
              value={draft.dailyCapGb}
              step={0.5}
              min={0.1}
              onChange={(dailyCapGb) => onDraftChange({ ...draft, dailyCapGb })}
            />
            <NumberField
              label="Monthly limit"
              unit="GB"
              value={draft.monthlyCapGb}
              step={5}
              min={1}
              onChange={(monthlyCapGb) => onDraftChange({ ...draft, monthlyCapGb })}
            />
            <NumberField
              label="Warn me at"
              unit="%"
              value={draft.warnAtPercent}
              step={5}
              min={10}
              max={100}
              onChange={(pct) => onDraftChange({ ...draft, warnAtPercent: Math.round(pct) })}
            />
          </div>
          <button
            type="button"
            className="btn btn-solid mt-auto !h-11 w-full"
            onClick={onSave}
            disabled={!dirty && !savedNote}
          >
            <span key={savedNote ? "saved" : "save"} className="swap flex items-center gap-1.5" aria-live="polite">
              {savedNote && !dirty ? (
                <>
                  <Check className="h-4 w-4" /> Limits saved
                </>
              ) : (
                "Save limits"
              )}
            </span>
          </button>
        </section>
      </div>

      <section className="panel panel-glow rise mt-4" style={stagger(3)}>
        <Switch
          checked={draft.autoBlockOnCap}
          onChange={() => onDraftChange({ ...draft, autoBlockOnCap: !draft.autoBlockOnCap })}
          className="w-full justify-between px-5 py-4"
        >
          <span>
            <span className="block text-[15px] font-medium">Turn off apps that pass their daily limit</span>
            <span className="block max-w-[68ch] text-[12.5px] text-mute">
              They stay offline until midnight or until you turn them back on.
              {overview.engineStage === "preview" &&
                " Needs Administrator rights to take effect."}{" "}
              Save to apply.
            </span>
          </span>
        </Switch>
      </section>

      {presets.length > 0 && (
        <section className="rise pt-9" style={stagger(4)}>
          <h2 className="px-1 text-[20px] font-medium tracking-tight">Data savers</h2>
          <p className="mb-3 px-1 text-[13px] text-mute">
            Turn off a whole group of background apps at once. Covers the apps Gauge has seen so far.
          </p>
          <div className="panel grid grid-cols-2 gap-px overflow-hidden bg-line">
            {presets.map((preset) => {
              const matches = apps.filter((app) =>
                preset.exePatterns.includes(app.exeName.toLowerCase()),
              );
              const blocked = matches.filter((app) => app.rule === "block").length;
              const on = matches.length > 0 && blocked === matches.length;
              return (
                <Switch
                  key={preset.id}
                  checked={on}
                  disabled={matches.length === 0}
                  onChange={() => onTogglePreset(preset, matches, !on)}
                  className="justify-between !rounded-none bg-surface px-5 py-4 transition-colors enabled:hover:bg-raised"
                >
                  <span className="min-w-0">
                    <span className="block text-[14.5px] font-medium">{preset.name}</span>
                    <span className="mt-0.5 block text-[12.5px] leading-relaxed text-mute">
                      {preset.description}
                    </span>
                    <span className="mt-1.5 block font-mono text-[11.5px] text-faint">
                      {matches.length === 0
                        ? "None found on this PC"
                        : `${blocked} of ${matches.length} offline`}
                    </span>
                  </span>
                </Switch>
              );
            })}
          </div>
        </section>
      )}

      <section className="rise pt-9" style={stagger(5)}>
        <h2 className="mb-3 px-1 text-[20px] font-medium tracking-tight">App limits</h2>
        <div className="panel overflow-hidden">
          {cappedApps.length === 0 ? (
            <p className="px-5 py-10 text-center text-mute">
              No app limits yet. In Apps, choose “Set limit” on any app.
            </p>
          ) : (
            cappedApps.map((app) => (
              <div key={app.id} className="row flex items-center justify-between gap-4 px-5">
                <AppIdentity
                  app={app}
                  online={isOnline(app, overview)}
                  onOpen={onOpenApp}
                  detail={`${formatBytes(app.downloadBytesToday + app.uploadBytesToday)} used today`}
                />
                <div className="flex shrink-0 items-center gap-4">
                  <span className="font-mono text-[12.5px]">{app.dailyCapMb} MB / day</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Remove limit for ${app.name}`}
                    onClick={() => onClearAppCap(app.id)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
        {overview.dbPath && (
          <p className="mt-4 truncate px-1 font-mono text-[11.5px] text-faint select-text">
            Stored in {overview.dbPath}
          </p>
        )}
      </section>
    </div>
  );
}

function WeekChart({
  history,
  dailyCapBytes,
}: {
  history: DailyUsagePoint[];
  dailyCapBytes: number;
}) {
  const totals = history.map((p) => p.downloadBytes + p.uploadBytes);
  const weekTotal = totals.reduce((sum, n) => sum + n, 0);
  const scale = Math.max(dailyCapBytes * 0.25, ...totals, 1024 * 1024) * 1.05;
  const capPct = (dailyCapBytes / scale) * 100;
  const [amount, unit] = formatBytes(weekTotal).split(" ");

  return (
    <section className="panel panel-glow rise flex flex-col p-5" style={stagger(1)}>
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-[13px] text-mute">Last 7 days</h2>
          <div className="flex items-baseline gap-1.5">
            <Roll value={amount} className="text-[46px] font-medium tracking-[-0.04em]" />
            <span className="text-[16px] text-mute">{unit}</span>
          </div>
        </div>
        <div className="flex gap-4 text-[12px] text-mute">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-ink" /> Download
          </span>
          <span className="flex items-center gap-1.5">
            <span className="hatch h-2.5 w-2.5 rounded-[3px] shadow-[inset_0_0_0_1px_var(--mute)]" />{" "}
            Upload
          </span>
        </div>
      </div>

      <div className="relative mt-6 grid min-h-[180px] flex-1 auto-cols-fr grid-flow-col gap-2.5">
        {capPct > 0 && capPct <= 100 && (
          <div
            className="pointer-events-none absolute inset-x-0 z-[1] border-t border-dashed border-mute"
            style={{ bottom: `${capPct}%` }}
          >
            <span className="absolute -top-2.5 right-0 rounded bg-surface px-1.5 text-[11px] text-mute">
              Daily limit
            </span>
          </div>
        )}
        {history.map((point, i) => {
          const total = totals[i];
          const downPct = (point.downloadBytes / scale) * 100;
          const upPct = (point.uploadBytes / scale) * 100;
          return (
            <div
              key={point.date}
              className="group relative flex h-full flex-col justify-end"
              title={`${point.date}: ↓ ${formatBytes(point.downloadBytes)} · ↑ ${formatBytes(point.uploadBytes)}`}
            >
              <div
                className="bar-grow flex h-full flex-col justify-end gap-[2px]"
                style={{ animationDelay: `${i * 20}ms` }}
              >
                {upPct > 0 && (
                  <div
                    className="hatch min-h-[3px] rounded-[5px] shadow-[inset_0_0_0_1px_var(--mute)]"
                    style={{ height: `${upPct}%` }}
                  />
                )}
                <div
                  className={`min-h-[3px] rounded-[5px] transition-opacity duration-300 group-hover:opacity-70 ${total > 0 ? "bg-ink" : "bg-line-strong"}`}
                  style={{ height: `${downPct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 grid auto-cols-fr grid-flow-col gap-2.5 text-center">
        {history.map((point, i) => (
          <div key={point.date} className={i === history.length - 1 ? "text-ink" : "text-mute"}>
            <div className="text-[12px]">
              {i === history.length - 1 ? "Today" : formatShortDate(point.date)}
            </div>
            <div className="font-mono text-[11px] whitespace-nowrap text-faint">
              {formatBytes(totals[i])}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
