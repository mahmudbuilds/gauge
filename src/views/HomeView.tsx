import { memo } from "react";
import { ArrowRight, ArrowUp } from "lucide-react";
import { formatBytes, formatSpeed } from "../api";
import type { Theme, TrafficSample } from "../App";
import { Dial, Waveform } from "../components/instruments";
import {
  AppIdentity,
  InternetSwitch,
  Roll,
  TickBar,
  formatPercent,
  percentOf,
  stagger,
} from "../components/ui";
import { isOnline, isWindowsApp, usedToday } from "../lib/apps";
import { useFlip } from "../lib/motion";
import type { AppEntry, SpeedTestProgress, SystemOverview } from "../types";

const GB = 1024 ** 3;
const TOP = 6;

/** The day in one sentence. Names an app only when it clearly leads. */
function headline(total: number, leader: AppEntry | undefined): string {
  if (total <= 0 || !leader) return "No app data measured yet today";
  const share = usedToday(leader) / total;
  if (share >= 0.99) return `${formatBytes(total)} used today, all by ${leader.name}`;
  if (share >= 0.5) return `${formatBytes(total)} used today, mostly ${leader.name}`;
  return `${formatBytes(total)} used today, led by ${leader.name}`;
}

export function HomeView({
  overview,
  apps,
  samples,
  theme,
  speedTest,
  onStartSpeedTest,
  onCancelSpeedTest,
  onToggleInternet,
  onOpenApps,
  onOpenLimits,
  onOpenApp,
}: {
  overview: SystemOverview;
  apps: AppEntry[];
  samples: TrafficSample[];
  theme: Theme;
  speedTest: SpeedTestProgress | null;
  onStartSpeedTest: () => void;
  onCancelSpeedTest: () => void;
  onToggleInternet: (id: string) => void;
  onOpenApps: () => void;
  onOpenLimits: () => void;
  onOpenApp: (id: string) => void;
}) {
  const { budget } = overview;
  const total = overview.totalBytesToday;
  const dailyPct = percentOf(total, budget.dailyCapGb * GB);
  const monthlyPct = percentOf(overview.totalBytesMonth, budget.monthlyCapGb * GB);

  const users = apps
    .filter((app) => usedToday(app) > 0)
    .sort((a, b) => usedToday(b) - usedToday(a) || a.name.localeCompare(b.name))
    .slice(0, TOP);
  const measured = users.length > 0;
  const listed = measured
    ? users
    : apps.filter((app) => app.isRunning && !isWindowsApp(app)).slice(0, TOP);
  const listRef = useFlip<HTMLDivElement>(listed.map((app) => app.id).join("|"));

  const testing = speedTest?.running ?? false;
  const [speed, speedUnit] = formatSpeed(
    testing && speedTest ? speedTest.downloadBps : overview.rateDownBps,
  ).split(" ");

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] gap-4">
        <section className="panel panel-glow rise flex flex-col overflow-hidden" style={stagger(0)}>
          <div className="px-7 pt-7">
            <h1 className="max-w-[18ch] text-[40px] leading-[1.05] font-medium tracking-[-0.04em] text-balance tabular-nums min-[1100px]:text-[48px]">
              {headline(total, users[0])}
            </h1>
          </div>
          <div className="mt-auto flex items-end justify-between gap-4 px-7 pt-7">
            <div>
              <h2 className="text-[12.5px] text-mute">{testing ? "Testing your speed" : "Downloading now"}</h2>
              <div className="flex items-baseline gap-1.5">
                <Roll value={speed} className="text-[30px] font-medium tracking-[-0.03em]" />
                <span className="text-[14px] text-mute">{speedUnit}</span>
                <span className="ml-3 flex items-center gap-1 font-mono text-[12.5px] text-mute">
                  <ArrowUp className="h-3.5 w-3.5" aria-label="Upload" />
                  {formatSpeed(overview.rateUpBps)}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3 pb-1.5">
              <SpeedResult result={speedTest} />
              <button
                type="button"
                className="btn btn-sm"
                onClick={testing ? onCancelSpeedTest : onStartSpeedTest}
                title="Downloads for 5 seconds, 10 MB at most, then stops by itself"
              >
                {testing && speedTest
                  ? `Stop, ${formatBytes(speedTest.bytesDownloaded)} used`
                  : "Test speed"}
              </button>
            </div>
          </div>
          <div className="mt-2 h-[96px] shrink-0">
            <Waveform samples={samples} theme={theme} />
          </div>
        </section>

        <section className="panel panel-glow rise flex flex-col p-5" style={stagger(1)}>
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] text-mute">Today's limit</h2>
            <button type="button" className="btn btn-sm" onClick={onOpenLimits}>
              Change
            </button>
          </div>
          <Dial pct={dailyPct} warnAt={budget.warnAtPercent}>
            <div className="flex items-baseline">
              <Roll value={formatPercent(dailyPct)} className="text-[46px] font-medium tracking-[-0.04em]" />
              <span className="text-[18px] text-mute">%</span>
            </div>
            <div className="text-[12.5px] text-mute tabular-nums">
              {formatBytes(total)} of {budget.dailyCapGb.toFixed(1)} GB
            </div>
            {dailyPct >= budget.warnAtPercent && (
              <span className="swap mt-1.5 rounded-[5px] bg-ink px-1.5 text-[11.5px] font-medium text-bg">
                {dailyPct >= 100 ? "Over limit" : "Near limit"}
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

      <section className="rise pt-5" style={stagger(2)}>
        <div className="mb-3 flex items-end justify-between px-1">
          <h2 className="text-[20px] font-medium tracking-tight">
            {measured ? "Using the most today" : "Open right now"}
          </h2>
          <button type="button" className="btn btn-sm group" onClick={onOpenApps}>
            All apps
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-300 group-hover:translate-x-0.5" />
          </button>
        </div>
        <div className="panel overflow-hidden">
          {listed.length === 0 && (
            <p className="px-5 py-10 text-center text-mute">Open an app and it shows up here.</p>
          )}
          <div ref={listRef}>
            {listed.map((app) => (
              <HomeRow
                key={app.id}
                app={app}
                online={isOnline(app, overview)}
                // Whole percents, so rows only re-render when the bar visibly moves.
                share={Math.round(percentOf(usedToday(app), total))}
                onOpen={onOpenApp}
                onToggleInternet={onToggleInternet}
              />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

function SpeedResult({ result }: { result: SpeedTestProgress | null }) {
  if (!result || result.running) return null;
  if (result.error) return <span className="text-[12px] text-mute">{result.error}</span>;
  if (result.bytesDownloaded === 0) return null;
  return (
    <span className="font-mono text-[12px] text-mute">Last test {formatSpeed(result.downloadBps)}</span>
  );
}

const HomeRow = memo(function HomeRow({
  app,
  online,
  share,
  onOpen,
  onToggleInternet,
}: {
  app: AppEntry;
  online: boolean;
  share: number;
  onOpen: (id: string) => void;
  onToggleInternet: (id: string) => void;
}) {
  const today = usedToday(app);
  return (
    <div
      data-id={app.id}
      className="row grid grid-cols-[minmax(0,1fr)_minmax(90px,220px)_76px_auto] items-center gap-5 px-5"
    >
      <AppIdentity
        app={app}
        online={online}
        detail={isWindowsApp(app) ? "Part of Windows" : app.exeName}
        onOpen={onOpen}
      />
      <span
        className={`h-[3px] overflow-hidden rounded-full bg-line ${today > 0 ? "" : "invisible"}`}
        aria-hidden="true"
      >
        <span
          className="block h-full origin-left bg-ink transition-transform duration-700"
          style={{ transform: `scaleX(${share / 100})` }}
        />
      </span>
      <span className="text-right font-mono text-[12.5px]">{today > 0 ? formatBytes(today) : ""}</span>
      <InternetSwitch app={app} online={online} onToggle={onToggleInternet} />
    </div>
  );
});
