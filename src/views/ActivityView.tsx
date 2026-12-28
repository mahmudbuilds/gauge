import { AlertTriangle, ArrowLeftRight, Cpu, Gauge, SlidersHorizontal } from "lucide-react";
import { formatTime } from "../api";
import { Roll, stagger } from "../components/ui";
import type { ActivityEntry, ActivityKind } from "../types";

const ICONS: Record<ActivityKind, typeof Cpu> = {
  ruleChange: SlidersHorizontal,
  modeChange: ArrowLeftRight,
  budgetChange: Gauge,
  alert: AlertTriangle,
  system: Cpu,
};

export function ActivityView({ activity }: { activity: ActivityEntry[] }) {
  return (
    <div className="mx-auto max-w-[760px]">
      <div className="rise mb-8 flex items-baseline gap-3">
        <h1 className="text-[44px] leading-none font-medium tracking-[-0.04em]">Activity</h1>
        <Roll value={String(activity.length)} className="text-[20px] text-faint" />
      </div>

      {activity.length === 0 ? (
        <p className="panel rise px-5 py-14 text-center text-mute" style={stagger(1)}>
          Nothing yet. Rule changes, budget warnings and system events show up here.
        </p>
      ) : (
        <ol>
          {activity.map((item, i) => {
            const Icon = ICONS[item.kind] ?? Cpu;
            const alert = item.kind === "alert";
            return (
              <li
                key={item.id}
                className="rise group relative flex gap-4 pb-7 last:pb-0"
                style={stagger(Math.min(i + 1, 14))}
              >
                {i < activity.length - 1 && (
                  <span className="absolute top-10 bottom-1 left-[17px] w-px bg-line-strong" />
                )}
                <span
                  className={`grid h-9 w-9 shrink-0 place-items-center rounded-full border transition-colors duration-300 group-hover:border-ink group-hover:bg-ink group-hover:text-bg ${
                    alert ? "border-ink bg-ink text-bg" : "border-line-strong text-mute"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1 select-text">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="truncate text-[14.5px] font-medium">
                      {item.subject}
                      {alert && <span className="sr-only"> (alert)</span>}
                    </span>
                    <time className="shrink-0 font-mono text-[12px] text-faint">
                      {formatTime(item.timestampMs)}
                    </time>
                  </div>
                  <p className="text-[13px] text-mute">{item.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
