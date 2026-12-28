import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityEntry,
  AppEntry,
  DataBudgetConfig,
  FirewallMode,
  RuleAction,
  SystemOverview,
} from "./types";

/**
 * Typed wrapper around Tauri's `invoke(...)` bridge.
 *
 * Educational note:
 * Every function here calls a matching `#[tauri::command]` in
 * `src-tauri/src/commands.rs`. Tauri serializes arguments to JSON, runs your
 * Rust code natively, and returns the deserialized response as a Promise.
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
};

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exponent);
  return `${value >= 10 || exponent === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exponent]}`;
}

export function formatTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
