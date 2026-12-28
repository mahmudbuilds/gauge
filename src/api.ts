import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ActivityEntry,
  AppEntry,
  DailyUsagePoint,
  DataBudgetConfig,
  FirewallMode,
  RuleAction,
  SystemOverview,
  TrafficTick,
} from "./types";

/**
 * Typed wrapper around Tauri's `invoke(...)` and `listen(...)` bridges.
 *
 * Educational note:
 * - Commands (`invoke`) are request/response calls initiated by React -> Rust.
 * - Events (`listen("gauge:tick")`) are push streams initiated by Rust -> React
 *   every second so live speeds update smoothly without React polling in a loop.
 */
export const gaugeApi = {
  getOverview: () => invoke<SystemOverview>("get_overview"),
  listApps: () => invoke<AppEntry[]>("list_apps"),
  refreshApps: () => invoke<AppEntry[]>("refresh_apps"),
  setAppRule: (id: string, action: RuleAction) =>
    invoke<AppEntry>("set_app_rule", { id, action }),
  setAppDailyCap: (id: string, dailyCapMb: number | null) =>
    invoke<AppEntry>("set_app_daily_cap", { id, dailyCapMb }),
  setFirewallEnabled: (enabled: boolean) =>
    invoke<SystemOverview>("set_firewall_enabled", { enabled }),
  setFirewallMode: (mode: FirewallMode) =>
    invoke<SystemOverview>("set_firewall_mode", { mode }),
  updateBudget: (config: DataBudgetConfig) =>
    invoke<SystemOverview>("update_budget", { config }),
  panicReset: () => invoke<SystemOverview>("panic_reset"),
  listActivity: () => invoke<ActivityEntry[]>("list_activity"),
  getDailyHistory: (days = 7) => invoke<DailyUsagePoint[]>("get_daily_history", { days }),
  relaunchAsAdmin: () => invoke<void>("relaunch_as_admin"),
  onTrafficTick: (handler: (tick: TrafficTick) => void): Promise<UnlistenFn> =>
    listen<TrafficTick>("gauge:tick", (event) => handler(event.payload)),
};

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exponent);
  return `${value >= 10 || exponent === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exponent]}`;
}

export function formatSpeed(bps: number): string {
  if (bps <= 0) return "0 B/s";
  return `${formatBytes(bps)}/s`;
}

export function formatShortDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return date.toLocaleDateString([], { weekday: "short", day: "numeric" });
}

export function formatTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
