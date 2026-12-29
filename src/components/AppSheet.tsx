import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { formatBytes, formatSpeed } from "../api";
import type { Theme, TrafficSample } from "../App";
import type { AppEntry, RuleAction } from "../types";
import { Dialog, SheetHeader } from "./dialog";
import { Waveform } from "./instruments";
import { flippedRule, isOnline, isWindowsApp, usedToday, type AccessPolicy } from "../lib/apps";
import { AppIcon, AppTags, Switch, TickBar, percentOf } from "./ui";

export function AppSheet({
  app,
  policy,
  open,
  samples,
  theme,
  perApp,
  onClose,
  onRuleChange,
  onSetCap,
  onReveal,
}: {
  app: AppEntry | null;
  policy: AccessPolicy;
  open: boolean;
  samples: TrafficSample[];
  theme: Theme;
  perApp: boolean;
  onClose: () => void;
  onRuleChange: (id: string, action: RuleAction) => void;
  onSetCap: (id: string, mb: number | null) => void;
  onReveal: (path: string) => void;
}) {
  const [cap, setCap] = useState("");
  const savedCap = app?.dailyCapMb ?? null;
  useEffect(() => setCap(savedCap ? String(savedCap) : ""), [app?.id, savedCap, open]);

  const today = app ? usedToday(app) : 0;
  const online = app !== null && isOnline(app, policy);
  const parsedCap = cap.trim() === "" ? null : Number(cap);
  const capValid = parsedCap === null || (Number.isInteger(parsedCap) && parsedCap > 0);

  return (
    <Dialog open={open} onClose={onClose} label={app ? `${app.name} details` : "App details"} variant="sheet">
      {app && (
        <>
          <SheetHeader onClose={onClose}>
            <div className="flex min-w-0 items-center gap-4">
              <AppIcon app={app} large />
              <div className="min-w-0">
                <h2 className="truncate text-[22px] leading-tight font-medium tracking-tight">{app.name}</h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-mute">
                  {app.isRunning
                    ? `${app.processCount} ${app.processCount === 1 ? "process" : "processes"}`
                    : "Not running"}
                  <AppTags app={app} online={online} />
                </div>
              </div>
            </div>
          </SheetHeader>

          <div className="divide-y divide-line border-t border-line px-6">
            <Switch
              checked={online}
              onChange={() => onRuleChange(app.id, flippedRule(app, policy))}
              className="w-full justify-between gap-6 !rounded-none py-4"
            >
              <span>
                <span className="block text-[15px] font-medium">Internet</span>
                <span className="block text-[12.5px] text-mute">
                  {isWindowsApp(app)
                    ? "Part of Windows. Turning this off can break your connection."
                    : online
                      ? "This app can connect."
                      : "This app can't connect."}
                </span>
              </span>
            </Switch>
            <Switch
              checked={app.rule === "allow"}
              onChange={() => onRuleChange(app.id, app.rule === "allow" ? "inherit" : "allow")}
              className="w-full justify-between gap-6 !rounded-none py-4"
            >
              <span>
                <span className="block text-[15px] font-medium">Always allow</span>
                <span className="block text-[12.5px] text-mute">
                  Never stopped by a limit or by strict mode.
                </span>
              </span>
            </Switch>
          </div>

          <section className="border-y border-line">
            <div className="flex items-baseline justify-between px-6 pt-4">
              <h3 className="text-[13px] text-mute">Last 60 seconds</h3>
              <span className="font-mono text-[12px]">
                ↓ {formatSpeed(app.rateDownBps)}
                <span className="ml-3 text-mute">↑ {formatSpeed(app.rateUpBps)}</span>
              </span>
            </div>
            <div className="h-32">
              {perApp ? (
                <Waveform samples={samples} theme={theme} />
              ) : (
                <p className="grid h-full place-items-center px-6 text-center text-[13px] text-mute">
                  Run Gauge as Administrator to see traffic for each app.
                </p>
              )}
            </div>
          </section>

          <section className="px-6 py-5">
            <div className="mb-3 flex items-baseline justify-between">
              <h3 className="text-[13px] text-mute">Today</h3>
              <span className="text-[24px] font-medium tracking-tight tabular-nums">{formatBytes(today)}</span>
            </div>
            <div className="flex justify-between font-mono text-[12px] text-mute">
              <span>↓ {formatBytes(app.downloadBytesToday)}</span>
              <span>↑ {formatBytes(app.uploadBytesToday)}</span>
            </div>
          </section>

          <form
            className="border-t border-line px-6 py-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (capValid) onSetCap(app.id, parsedCap);
            }}
          >
            <label htmlFor="sheet-cap" className="text-[13px] text-mute">
              Daily limit in MB
            </label>
            <div className="mt-2 flex gap-2">
              <input
                id="sheet-cap"
                type="number"
                min={1}
                step={1}
                value={cap}
                placeholder="No limit"
                onChange={(e) => setCap(e.target.value)}
                className="h-9 min-w-0 flex-1 rounded-full border border-line-strong bg-transparent px-4 font-mono text-[13px] outline-none placeholder:text-faint focus:border-ink"
              />
              <button type="submit" className="btn btn-solid" disabled={!capValid || parsedCap === savedCap}>
                Save limit
              </button>
            </div>
            <p className="mt-2 text-[12.5px] text-mute">
              {policy.budget.autoBlockOnCap
                ? "The app goes offline at this limit until midnight."
                : "Gauge warns you at this limit. To stop the app too, turn that on in Limits."}
            </p>
            {savedCap !== null && (
              <div className="mt-4">
                <TickBar pct={percentOf(today, savedCap * 1024 * 1024)} />
              </div>
            )}
          </form>

          <section className="border-t border-line px-6 py-5">
            <p className="mb-3 font-mono text-[12px] leading-relaxed break-all text-mute select-text">{app.exePath}</p>
            <button type="button" className="btn btn-sm" onClick={() => onReveal(app.exePath)}>
              <FolderOpen className="h-3.5 w-3.5" /> Show in folder
            </button>
          </section>
        </>
      )}
    </Dialog>
  );
}
