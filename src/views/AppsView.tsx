import { memo } from "react";
import { ChevronDown, RefreshCw, Search, X } from "lucide-react";
import { formatBytes } from "../api";
import type { AppGroup, AppSort } from "../App";
import { AppIdentity, InternetSwitch, LiveRate, Segmented, percentOf, stagger } from "../components/ui";
import { isOnline, isWindowsApp, usedToday, type AccessPolicy } from "../lib/apps";
import { useVirtualRows } from "../lib/useVirtualRows";
import type { AppEntry } from "../types";

/** Matches `.row` in index.css. */
const ROW_HEIGHT = 64;

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_116px_80px_110px_84px] items-center gap-3 px-5 min-[1100px]:gap-6";

const EMPTY: Record<AppGroup, string> = {
  yours: "No apps found yet. Open one, then rescan.",
  windows: "No Windows processes found yet.",
  offline: "Nothing is offline. Turn an app's internet off and it shows up here.",
};

export function AppsView({
  apps,
  counts,
  policy,
  query,
  onQueryChange,
  group,
  onGroupChange,
  sortBy,
  onSortChange,
  onToggleInternet,
  onOpenApp,
  onRescan,
  rescanning,
}: {
  apps: AppEntry[];
  counts: Record<AppGroup, number>;
  policy: AccessPolicy;
  query: string;
  onQueryChange: (val: string) => void;
  group: AppGroup;
  onGroupChange: (val: AppGroup) => void;
  sortBy: AppSort;
  onSortChange: (val: AppSort) => void;
  onToggleInternet: (id: string) => void;
  onOpenApp: (id: string) => void;
  onRescan: () => void;
  rescanning: boolean;
}) {
  const rows = useVirtualRows(apps.length, ROW_HEIGHT);
  const searching = query.trim() !== "";
  const count = (key: AppGroup) => (
    <span className="ml-1.5 font-mono text-[11.5px] opacity-60">{counts[key]}</span>
  );

  return (
    <div>
      <div className="rise mb-6 flex items-center justify-between gap-3 px-1">
        <h1 className="text-[44px] leading-none font-medium tracking-[-0.04em]">Apps</h1>
        <button type="button" className="btn btn-sm" onClick={onRescan} disabled={rescanning}>
          <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? "animate-spin" : ""}`} />
          Rescan
        </button>
      </div>

      <div className="rise mb-4 flex items-center gap-3" style={stagger(1)}>
        <Segmented
          label="Group"
          options={[
            { key: "yours", label: <>Your apps{count("yours")}</> },
            { key: "windows", label: <>Windows{count("windows")}</> },
            { key: "offline", label: <>Offline{count("offline")}</> },
          ]}
          value={group}
          onChange={(next) => {
            onQueryChange("");
            onGroupChange(next);
          }}
          itemClassName="h-8 px-3.5 text-[12.5px]"
        />

        <div className="group relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-faint transition-colors group-focus-within:text-ink" />
          <input
            type="text"
            id="app-search"
            aria-label="Search all apps"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search all apps"
            className="h-[38px] w-full rounded-full border border-line bg-surface pr-10 pl-11 text-[13px] outline-none transition-colors placeholder:text-faint hover:border-line-strong focus:border-ink"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => onQueryChange("")}
              className="absolute top-1/2 right-2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-mute hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="relative">
          <select
            aria-label="Sort apps"
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as AppSort)}
            className="h-[38px] appearance-none rounded-full border border-line bg-surface pr-9 pl-4 text-[12.5px] font-medium transition-colors hover:border-line-strong"
          >
            <option value="usage">Most data today</option>
            <option value="speed">Fastest now</option>
            <option value="name">Name</option>
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3.5 h-3.5 w-3.5 -translate-y-1/2 text-mute" />
        </div>
      </div>

      {group === "windows" && !searching && (
        <p className="swap mb-4 px-1 text-[13px] text-mute">
          These are parts of Windows. Turning one off can break updates, search or your whole
          connection.
        </p>
      )}

      <div className="panel rise overflow-hidden" style={stagger(2)}>
        <div className={`${COLUMNS} h-11 border-b border-line text-[12.5px] text-faint`}>
          <span>App</span>
          <span>Now</span>
          <span>Today</span>
          <span>Daily limit</span>
          <span className="text-right">Internet</span>
        </div>

        {apps.length === 0 && (
          <div className="swap flex flex-col items-center gap-4 py-16 text-mute">
            <p>{searching ? `No app matches “${query.trim()}”.` : EMPTY[group]}</p>
            {searching && (
              <button type="button" className="btn btn-sm" onClick={() => onQueryChange("")}>
                Clear search
              </button>
            )}
          </div>
        )}

        <div ref={rows.ref} className="relative" style={{ height: apps.length * ROW_HEIGHT }}>
          {apps.slice(rows.start, rows.end).map((app, i) => (
            <AppRow
              key={app.id}
              app={app}
              online={isOnline(app, policy)}
              index={rows.start + i}
              onToggleInternet={onToggleInternet}
              onOpenApp={onOpenApp}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Memoised: a tick re-renders only the rows whose numbers changed. */
const AppRow = memo(function AppRow({
  app,
  online,
  index,
  onToggleInternet,
  onOpenApp,
}: {
  app: AppEntry;
  online: boolean;
  index: number;
  onToggleInternet: (id: string) => void;
  onOpenApp: (id: string) => void;
}) {
  const today = usedToday(app);
  const limitPct = percentOf(today, (app.dailyCapMb ?? 0) * 1024 * 1024);
  return (
    <div
      data-id={app.id}
      className={`row ${COLUMNS} row-abs`}
      style={{ transform: `translateY(${index * ROW_HEIGHT}px)` }}
    >
      <AppIdentity
        app={app}
        online={online}
        detail={isWindowsApp(app) ? "Part of Windows" : app.exeName}
        onOpen={onOpenApp}
      />
      <LiveRate app={app} />
      <span
        className="font-mono text-[12.5px]"
        title={`↓ ${formatBytes(app.downloadBytesToday)} · ↑ ${formatBytes(app.uploadBytesToday)}`}
      >
        {formatBytes(today)}
      </span>
      {app.dailyCapMb ? (
        <span>
          <span className="font-mono text-[12.5px]">{app.dailyCapMb} MB</span>
          <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-line-strong">
            <span
              className="block h-full origin-left bg-ink transition-transform duration-700"
              style={{ transform: `scaleX(${Math.min(limitPct, 100) / 100})` }}
            />
          </span>
        </span>
      ) : (
        <button
          type="button"
          aria-label={`Set a daily limit for ${app.name}`}
          onClick={() => onOpenApp(app.id)}
          className="w-fit rounded-md text-left text-[12.5px] text-faint underline-offset-3 transition-colors hover:text-ink hover:underline"
        >
          Set limit
        </button>
      )}
      <span className="flex justify-end">
        <InternetSwitch app={app} online={online} onToggle={onToggleInternet} />
      </span>
    </div>
  );
});
