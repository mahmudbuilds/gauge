import { memo } from "react";
import { ArrowRight, ArrowUp } from "lucide-react";
import { formatBytes, formatSpeed } from "../api";
import type { Theme, TrafficSample } from "../App";
import { Dial, Waveform } from "../components/instruments";
import {
  AppIdentity,
  LiveRate,
  Roll,
  RuleSwitch,
  TickBar,
  formatPercent,
  percentOf,
  stagger,
} from "../components/ui";
import { useFlip } from "../lib/motion";
import type { AppEntry, FirewallMode, RuleAction, SpeedTestProgress, SystemOverview } from "../types";

const GB = 1024 ** 3;

const MODES: { key: FirewallMode; title: string; description: string }[] = [
  {
    key: "allowByDefault",
    title: "Allow by default",
    description: "Apps connect normally until you block them. The safe place to start.",
  },
  {
    key: "blockByDefault",
    title: "Block by default",
    description: "Strict allowlist. Nothing gets online until you explicitly allow it.",
  },
];

export function OverviewView({
  overview,
  apps,
  samples,
  theme,
  speedTest,
  onStartSpeedTest,
  onCancelSpeedTest,
  onModeChange,
  onRuleChange,
  onOpenApps,
  onOpenApp,
}: {
  overview: SystemOverview;
  apps: AppEntry[];
  samples: TrafficSample[];
  theme: Theme;
  speedTest: SpeedTestProgress | null;
  onStartSpeedTest: () => void;
  onCancelSpeedTest: () => void;
  onModeChange: (mode: FirewallMode) => void;
  onRuleChange: (id: string, action: RuleAction) => void;
  onOpenApps: () => void;
  onOpenApp: (id: string) => void;
}) {
  const { budget } = overview;
  const dailyPct = percentOf(overview.totalBytesToday, budget.dailyCapGb * GB);
  const monthlyPct = percentOf(overview.totalBytesMonth, budget.monthlyCapGb * GB);
  const displayDownBps =
    speedTest?.running && speedTest.downloadBps > 0 ? speedTest.downloadBps : overview.rateDownBps;
  const [speed, speedUnit] = formatSpeed(displayDownBps).split(" ");
  const remainingSecs = speedTest?.running
    ? Math.max(0, Math.ceil((speedTest.maxDurationMs - speedTest.elapsedMs) / 1000))
    : 0;
  const topApps = apps.slice(0, 8);
  const listRef = useFlip<HTMLDivElement>(topApps.map((app) => app.id).join("|"));
  const modeIndex = MODES.findIndex((mode) => mode.key === overview.firewallMode);

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Overview</h1>

      <div className="grid grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] gap-4">
        <section className="panel panel-glow rise flex min-h-[340px] flex-col overflow-hidden" style={stagger(0)}>
          <div className="flex items-center justify-between gap-3 px-6 pt-5">
            <div className="flex items-center gap-3">
              <h2 className="text-[13px] text-mute">
                {speedTest?.running ? "Testing speed (5s cap)" : "Downloading now"}
              </h2>
              {speedTest && !speedTest.running && !speedTest.error && speedTest.bytesDownloaded > 0 && (
                <span className="font-mono text-[12px] text-faint">
                  Last 5s test: {formatSpeed(speedTest.downloadBps)}
                  {speedTest.latencyMs !== null ? ` · ${speedTest.latencyMs} ms` : ""}
                  {` · ${formatBytes(speedTest.bytesDownloaded)} used`}
                </span>
              )}
              {speedTest?.error && (
                <span className="text-[12px] text-mute">{speedTest.error}</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="btn btn-sm"
                onClick={speedTest?.running ? onCancelSpeedTest : onStartSpeedTest}
                title="Runs a 5-second (max 10 MB) download test and stops automatically to preserve data"
              >
                {speedTest?.running
                  ? `Stop (${remainingSecs}s · ${formatBytes(speedTest.bytesDownloaded)})`
                  : "Test 5s"}
              </button>
              <span className="text-[13px] text-faint">Last 60 seconds</span>
            </div>
          </div>
          <div className="flex items-end justify-between px-6 pt-1">
            <div className="flex items-baseline gap-2.5">
              <Roll
                value={speed}
                className="text-[84px] font-medium tracking-[-0.055em] min-[1100px]:text-[104px]"
              />
              <span className="text-[22px] text-mute">{speedUnit}</span>
            </div>
            <div className="flex items-center gap-1.5 pb-5 font-mono text-[13px] text-mute">
              <ArrowUp className="h-3.5 w-3.5" aria-label="Upload" />
              {formatSpeed(overview.rateUpBps)}
            </div>
          </div>
          <div className="mt-2 min-h-[120px] flex-1">
            <div className="h-full max-h-[170px] min-h-[120px]">
              <Waveform samples={samples} theme={theme} />
            </div>
          </div>
        </section>

        <section className="panel panel-glow rise flex flex-col p-5" style={stagger(1)}>
          <h2 className="text-[13px] text-mute">Today's budget</h2>
          <Dial pct={dailyPct} warnAt={budget.warnAtPercent}>
            <div className="flex items-baseline">
              <Roll
                value={formatPercent(dailyPct)}
                className="text-[46px] font-medium tracking-[-0.04em]"
              />
              <span className="text-[18px] text-mute">%</span>
            </div>
            <div className="text-[12.5px] text-mute tabular-nums">
              {formatBytes(overview.totalBytesToday)} of {budget.dailyCapGb.toFixed(1)} GB
            </div>
            {dailyPct >= budget.warnAtPercent && (
              <span className="swap mt-1.5 rounded-[5px] bg-ink px-1.5 text-[11.5px] font-medium text-bg">
                {dailyPct >= 100 ? "Over cap" : "Near cap"}
              </span>
            )}
          </Dial>
          <div className="mt-auto pt-2">
            <div className="mb-2 flex items-baseline justify-between text-[12.5px] tabular-nums">
              <span className="text-mute">This month</span>
              <span>
                {formatBytes(overview.totalBytesMonth)}
                <span className="text-faint"> / {budget.monthlyCapGb.toFixed(0)} GB</span>
              </span>
            </div>
            <TickBar pct={monthlyPct} />
          </div>
        </section>
      </div>

      <div className="grid grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] gap-4">
        <section
          className="panel panel-glow rise isolate grid grid-cols-2 p-1.5"
          style={stagger(2)}
          role="group"
          aria-label="Default firewall policy"
        >
          <span
            className="seg-pill !inset-[6px_auto_6px_6px] !rounded-[13px]"
            data-tone="invert"
            style={{ width: "calc((100% - 12px) / 2)", transform: `translateX(${modeIndex * 100}%)` }}
          />
          {MODES.map((mode) => (
            <button
              key={mode.key}
              type="button"
              aria-pressed={mode.key === overview.firewallMode}
              onClick={() => onModeChange(mode.key)}
              className="group relative z-[1] rounded-[13px] px-5 py-4 text-left"
            >
              <span className="block text-[17px] font-medium tracking-tight">{mode.title}</span>
              <span className="mt-1 block max-w-[34ch] text-[12.5px] leading-relaxed text-mute transition-colors group-hover:text-ink">
                {mode.description}
              </span>
            </button>
          ))}
        </section>

        <section className="panel panel-glow rise grid grid-cols-3 items-center px-2" style={stagger(3)}>
          {[
            ["Running", overview.runningApps],
            ["Blocked", overview.blockedApps],
            ["Custom rules", overview.customRulesCount],
          ].map(([label, value]) => (
            <div key={label} className="px-3">
              <Roll value={String(value)} className="text-[30px] font-medium tracking-[-0.03em]" />
              <div className="text-[12.5px] whitespace-nowrap text-mute">{label}</div>
            </div>
          ))}
        </section>
      </div>

      <section className="rise pt-5" style={stagger(4)}>
        <div className="mb-3 flex items-end justify-between px-1">
          <h2 className="text-[20px] font-medium tracking-tight">Top apps</h2>
          <button type="button" className="btn btn-sm group" onClick={onOpenApps}>
            All {apps.length} apps
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-300 group-hover:translate-x-0.5" />
          </button>
        </div>
        <div className="panel overflow-hidden">
          {topApps.length === 0 && (
            <p className="px-5 py-10 text-center text-mute">
              No apps found yet. Rescan to look again.
            </p>
          )}
          <div ref={listRef}>
            {topApps.map((app) => (
              <TopAppRow key={app.id} app={app} onOpen={onOpenApp} onRuleChange={onRuleChange} />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

const TopAppRow = memo(function TopAppRow({
  app,
  onOpen,
  onRuleChange,
}: {
  app: AppEntry;
  onOpen: (id: string) => void;
  onRuleChange: (id: string, action: RuleAction) => void;
}) {
  return (
    <div
      data-id={app.id}
      className="row grid grid-cols-[minmax(0,1fr)_120px_76px_auto] items-center gap-4 px-5"
    >
      <AppIdentity app={app} detail={app.exeName} onOpen={onOpen} />
      <LiveRate app={app} />
      <span className="text-right font-mono text-[12.5px]">
        {formatBytes(app.downloadBytesToday + app.uploadBytesToday)}
      </span>
      <RuleSwitch app={app} onChange={onRuleChange} />
    </div>
  );
});
