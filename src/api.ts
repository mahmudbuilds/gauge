import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  ActivityEntry,
  AppEntry,
  ConfigImportResult,
  DailyUsagePoint,
  DataBudgetConfig,
  DataSaverPreset,
  FirewallMode,
  PendingAppPrompt,
  PresetApplyResult,
  RuleAction,
  SpeedTestProgress,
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
  listPresets: () => invoke<DataSaverPreset[]>("list_presets"),
  applyPreset: (presetId: string, block: boolean) =>
    invoke<PresetApplyResult>("apply_preset", { presetId, block }),
  /** App id -> PNG data URL. Apps without an icon are left out. */
  getAppIcons: (ids: string[]) => invoke<Record<string, string>>("get_app_icons", { ids }),
  exportConfig: () => invoke<string>("export_config_json"),
  importConfig: (json: string) => invoke<ConfigImportResult>("import_config_json", { json }),
  setPromptNewApps: (enabled: boolean) =>
    invoke<SystemOverview>("set_prompt_new_apps", { enabled }),
  setCloseToTray: (enabled: boolean) => invoke<SystemOverview>("set_close_to_tray", { enabled }),
  setOnboardingDone: (done: boolean) => invoke<SystemOverview>("set_onboarding_done", { done }),
  quit: () => invoke<void>("quit_app"),
  listPendingPrompts: () => invoke<PendingAppPrompt[]>("list_pending_prompts"),
  resolveAppPrompt: (appId: string, action: RuleAction) =>
    invoke<AppEntry>("resolve_app_prompt", { appId, action }),
  onNewApp: (handler: (prompt: PendingAppPrompt) => void): Promise<UnlistenFn> =>
    listen<PendingAppPrompt>("gauge:new-app", (event) => handler(event.payload)),
  /** Match the native title bar to the app theme. */
  setWindowTheme: (theme: "dark" | "light") => invoke<void>("set_window_theme", { theme }),
  startSpeedTest: (durationSecs = 5) => invoke<void>("start_speed_test", { durationSecs }),
  cancelSpeedTest: () => invoke<void>("cancel_speed_test"),
  onSpeedTest: (handler: (progress: SpeedTestProgress) => void): Promise<UnlistenFn> =>
    listen<SpeedTestProgress>("gauge:speedtest", (event) => handler(event.payload)),
  revealInFolder: (path: string) => revealItemInDir(path),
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
