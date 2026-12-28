import { memo } from "react";
import { Check, ChevronDown, RefreshCw, Search, X } from "lucide-react";
import { formatBytes } from "../api";
import type { AppFilter, AppSort } from "../App";
import {
  AppIdentity,
  LiveRate,
  Roll,
  RuleSwitch,
  Segmented,
  percentOf,
  stagger,
} from "../components/ui";
import { useVirtualRows } from "../lib/useVirtualRows";
import type { AppEntry, RuleAction } from "../types";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "running", label: "Running" },
  { key: "blocked", label: "Blocked" },
  { key: "custom", label: "Custom" },
] as const;

/** Matches `.row` in index.css. */
const ROW_HEIGHT = 64;

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_116px_96px_116px_184px] items-center gap-3 px-5 min-[1100px]:gap-5";

export function AppsView({
  apps,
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
  onOpenApp,
  onRescan,
  rescanning,
}: {
  apps: AppEntry[];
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
  onOpenApp: (id: string) => void;
  onRescan: () => void;
  rescanning: boolean;
}) {
  const rows = useVirtualRows(apps.length, ROW_HEIGHT);

  return (
    <div>
      <div className="rise mb-6 flex items-baseline gap-3 px-1">
        <h1 className="text-[44px] leading-none font-medium tracking-[-0.04em]">Applications</h1>
        <Roll value={String(apps.length)} className="text-[20px] text-faint" />
        <button type="button" className="btn btn-sm ml-auto self-center" onClick={onRescan} disabled={rescanning}>
          <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? "animate-spin" : ""}`} />
          Rescan
        </button>
      </div>

      <div className="rise mb-4 flex items-center gap-3" style={stagger(1)}>
        <div className="group relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-faint transition-colors group-focus-within:text-ink" />
          <input
            type="text"
            id="app-search"
            aria-label="Search applications"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Name or path"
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

        <Segmented
          label="Filter applications"
          options={FILTERS}
          value={filter}
          onChange={onFilterChange}
          itemClassName="h-8 px-3.5 text-[12.5px]"
        />

        <div className="relative">
          <select
            aria-label="Sort applications"
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as AppSort)}
            className="h-[38px] appearance-none rounded-full border border-line bg-surface pr-9 pl-4 text-[12.5px] font-medium transition-colors hover:border-line-strong"
          >
            <option value="default">Smart order</option>
            <option value="usage">Most data today</option>
            <option value="speed">Live speed</option>
            <option value="name">Name</option>
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3.5 h-3.5 w-3.5 -translate-y-1/2 text-mute" />
        </div>
      </div>

      <div className="panel rise overflow-hidden" style={stagger(2)}>
        <div className={`${COLUMNS} h-11 border-b border-line text-[12.5px] text-faint`}>
          <span>App</span>
          <span>Live</span>
          <span>Today</span>
          <span className="pl-2.5">Daily cap</span>
          <span>Rule</span>
        </div>

        {apps.length === 0 && (
          <div className="swap flex flex-col items-center gap-4 py-16 text-mute">
            <p>No apps match this search or filter.</p>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onQueryChange("");
                onFilterChange("all");
              }}
            >
              Show all apps
            </button>
          </div>
        )}

        <div ref={rows.ref} className="relative" style={{ height: apps.length * ROW_HEIGHT }}>
          {apps.slice(rows.start, rows.end).map((app, i) => (
            <AppRow
              key={app.id}
              app={app}
              index={rows.start + i}
              capDraft={editingCapId === app.id ? capDraft : null}
              onStartEditCap={onStartEditCap}
              onCapDraftChange={onCapDraftChange}
              onCancelEditCap={onCancelEditCap}
              onSaveCap={onSaveCap}
              onRuleChange={onRuleChange}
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
  index,
  capDraft,
  onStartEditCap,
  onCapDraftChange,
  onCancelEditCap,
  onSaveCap,
  onRuleChange,
  onOpenApp,
}: {
  app: AppEntry;
  index: number;
  /** Text being edited, or null when this row isn't being edited. */
  capDraft: string | null;
  onStartEditCap: (app: AppEntry) => void;
  onCapDraftChange: (val: string) => void;
  onCancelEditCap: () => void;
  onSaveCap: (id: string) => void;
  onRuleChange: (id: string, action: RuleAction) => void;
  onOpenApp: (id: string) => void;
}) {
  const today = app.downloadBytesToday + app.uploadBytesToday;
  const capPct = percentOf(today, (app.dailyCapMb ?? 0) * 1024 * 1024);
  return (
    <div
      data-id={app.id}
      className={`row ${COLUMNS} row-abs`}
      style={{ transform: `translateY(${index * ROW_HEIGHT}px)` }}
    >
      <AppIdentity app={app} detail={app.exePath} onOpen={onOpenApp} />
      <LiveRate app={app} />
      <span
        className="font-mono text-[12.5px]"
        title={`↓ ${formatBytes(app.downloadBytesToday)} · ↑ ${formatBytes(app.uploadBytesToday)}`}
      >
        {formatBytes(today)}
      </span>

      {capDraft !== null ? (
        <form
          className="swap flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveCap(app.id);
          }}
        >
          <input
            type="number"
            min={1}
            value={capDraft}
            onChange={(e) => onCapDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onCancelEditCap();
            }}
            placeholder="MB"
            aria-label={`Daily cap for ${app.name} in MB. Leave empty for no limit`}
            autoFocus
            className="h-7 w-[52px] rounded-full border border-ink bg-transparent px-2.5 font-mono text-[12px] outline-none placeholder:text-faint"
          />
          <button type="submit" className="btn btn-solid btn-sm btn-icon" aria-label="Save cap">
            <Check className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="Cancel"
            onClick={onCancelEditCap}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => onStartEditCap(app)}
          title="Set a daily cap"
          className="rounded-lg border border-transparent px-2.5 py-1 text-left text-[12.5px] whitespace-nowrap transition-colors hover:border-line-strong"
        >
          {app.dailyCapMb ? (
            <>
              <span className="font-mono">{app.dailyCapMb} MB</span>
              <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-line-strong">
                <span
                  className="block h-full origin-left bg-ink transition-transform duration-700"
                  style={{ transform: `scaleX(${Math.min(capPct, 100) / 100})` }}
                />
              </span>
            </>
          ) : (
            <span className="text-faint">No limit</span>
          )}
        </button>
      )}

      <RuleSwitch app={app} onChange={onRuleChange} />
    </div>
  );
});
