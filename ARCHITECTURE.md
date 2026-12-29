# Gauge Architecture Reference

This document details Gauge's internal OS integrations, persistence schema, concurrency design, and Tauri v2 IPC contract.

---

## 1. Windows Filtering Platform (WFP) Design (`crates/gauge-core/src/wfp.rs`)

Gauge enforces per-application firewall rules inside a dedicated, isolated WFP dynamic session.

### Session & Sublayer
- **Session Flag:** `FWPM_SESSION_FLAG_DYNAMIC` — every sublayer and filter registered under this session is automatically deleted by Windows when the handle closes or the process terminates.
- **Sublayer GUID:** `{7c41a92e-4f5d-4b81-9c62-8e3d51b02a94}` (`weight = 0xFFFE`).
- **Enforced ALE Layers (4 per rule):**
  1. `FWPM_LAYER_ALE_AUTH_CONNECT_V4` (outbound IPv4)
  2. `FWPM_LAYER_ALE_AUTH_CONNECT_V6` (outbound IPv6)
  3. `FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4` (inbound IPv4)
  4. `FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6` (inbound IPv6)

### Filter Priority Hierarchy

| Weight | Purpose | Condition | Action |
|---|---|---|---|
| **15** | Loopback bypass | `FWPM_CONDITION_FLAGS` (`FWP_CONDITION_FLAG_IS_LOOPBACK`) | `FWP_ACTION_PERMIT` |
| **15** | Gauge self-permit (`BlockByDefault` only) | `FWPM_CONDITION_ALE_APP_ID` (`current_exe()`) | `FWP_ACTION_PERMIT` |
| **10** | Per-app rules & cap auto-blocks | `FWPM_CONDITION_ALE_APP_ID` (`FwpmGetAppIdFromFileName0`) | `FWP_ACTION_PERMIT` or `FWP_ACTION_BLOCK` (`FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT`) |
| **1** | Strict allowlist catch-all (`BlockByDefault` only) | *(none)* | `FWP_ACTION_BLOCK` (`FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT`) |

### Atomic Reconciliation
1. `GaugeEngine::compile_firewall_plan()` compiles the engine state (enabled flag, mode, explicit rules, and daily-cap auto-blocks) into an OS-independent `FirewallPolicyPlan`.
2. `WfpController::sync(&plan)` wraps filter replacement inside `FwpmTransactionBegin0` → delete prior IDs → add new filters → `FwpmTransactionCommit0` (calling `FwpmTransactionAbort0` on any error).
3. When `firewall_enabled == false`, or when `AllowByDefault` has zero blocked apps, **zero WFP filters** are installed.
4. When launched without Administrator privileges, `FwpmEngineOpen0` returns `ERROR_ACCESS_DENIED` and `WfpController` transitions cleanly to `FirewallBackendStatus::ElevationRequired` (`EngineStage::Preview`).

---

## 2. Windows ETW Network Metering (`crates/gauge-core/src/meter.rs`)

### Trace Session
- **Session Name:** `"GaugeNetworkMonitor"`
- **Mode:** `EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_SYSTEM_LOGGER_MODE` (isolated from Windows' single `"NT Kernel Logger"` so Gauge never conflicts with Resource Monitor or Sysinternals tools).
- **Flags:** `EVENT_TRACE_FLAG_NETWORK_TCPIP`, `FlushTimer = 1` second.
- **Cleanup:** Any stale `"GaugeNetworkMonitor"` session is stopped before starting, and `Drop` invokes `ControlTraceW(..., EVENT_TRACE_CONTROL_STOP)` + `CloseTrace`.

### Event Decoding (`parse_kernel_network_event`)
- **Providers:**
  - TcpIp MOF: `{9a280ac0-c8e0-11d1-84e2-00c04fb998a2}`
  - UdpIp MOF: `{bf3a50c5-a9c9-4988-a005-2df0b7c80f80}`
- **Opcodes:**
  - `10` (IPv4 Send) / `26` (IPv6 Send) → `TrafficDirection::Upload`
  - `11` (IPv4 Recv) / `27` (IPv6 Recv) → `TrafficDirection::Download`
- **Payload Layout:** Both IPv4 (`TypeGroup1`) and IPv6 (`TypeGroup2`) MOF structures store `PID: u32` at bytes `0..4` and `size: u32` at bytes `4..8` (falling back to `EventHeader.ProcessId` if payload PID is `0`).
- **PID Resolution:** Cached per tick via `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `QueryFullProcessImageNameW` (PID `4` maps to `"Windows System"`). The PID cache clears every 60 seconds to prevent stale attribution from recycled PIDs.
- **Non-Elevated Fallback:** On `ERROR_ACCESS_DENIED`, `NetworkMeter` falls back to `sysinfo::Networks` (skipping loopback interfaces) to report live PC-wide throughput while setting `MeteringStatus::ElevationRequired`.

---

## 3. Local SQLite Storage (`crates/gauge-core/src/storage.rs`)

- **Path:** `%LOCALAPPDATA%\Gauge\gauge.db` (bundled SQLite via `rusqlite`, `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`).
- **Tables:**
  - `settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)` — `firewall_enabled`, `firewall_mode`, `prompt_new_apps`, `monthly_cap_gb`, `daily_cap_gb`, `warn_at_percent`, `auto_block_on_cap`.
  - `apps (id TEXT PRIMARY KEY, name, exe_name, exe_path, rule, daily_cap_mb, last_seen_ms)` — normalized lowercase full `.exe` path is the primary key.
  - `daily_usage (date TEXT, app_id TEXT, download_bytes INTEGER, upload_bytes INTEGER, PRIMARY KEY (date, app_id))` — indexed on `date` (`YYYY-MM-DD`).
- **Midnight Rollover:** On each traffic tick, `GaugeEngine` compares `local_today()` against `current_date`. On date change, today's counters and daily alert flags reset cleanly, `month_bytes_before_today` updates, and any auto-blocked daily-cap filters are cleared via `sync_wfp()`.

---

## 4. Native Icon Extraction (`crates/gauge-core/src/icons.rs`)

- Uses `ExtractIconExW` to extract only icons actually embedded in the executable (avoiding generic placeholder icons for headless system tools).
- Reads 32-bit top-down BGRA pixels via `GetIconInfo` + `GetDIBits`, synthesizes alpha from `hbmMask` for legacy 24-bit icons, encodes compact RGBA PNG via `png`, and caches `app_id -> Option<String>` (`data:image/png;base64,...`) in `AppState.icons` (separate mutex from `AppState.engine`).

---

## 5. Tauri v2 IPC Reference (`src-tauri/src/commands.rs`)

### Commands (`invoke`)

| Command | Arguments | Returns | Purpose |
|---|---|---|---|
| `get_overview` | — | `SystemOverview` | Dashboard metrics, firewall/ETW status, totals, and budget |
| `list_apps` | — | `AppEntry[]` | All known apps sorted by custom rules, today's usage, running state |
| `refresh_apps` | — | `AppEntry[]` | Trigger an immediate process scan |
| `set_app_rule` | `{ id, action }` | `AppEntry` | Set `inherit`, `allow`, or `block`; persists to SQLite & syncs WFP |
| `set_app_daily_cap` | `{ id, dailyCapMb }` | `AppEntry` | Set or clear (`null`) a per-app daily MB cap |
| `set_firewall_enabled` | `{ enabled }` | `SystemOverview` | Master pause/resume switch (clears all WFP filters when paused) |
| `set_firewall_mode` | `{ mode }` | `SystemOverview` | Switch between `allowByDefault` and `blockByDefault` |
| `update_budget` | `{ config }` | `SystemOverview` | Update daily/monthly GB caps, warning threshold, and `autoBlockOnCap` |
| `panic_reset` | — | `SystemOverview` | Clear all custom rules, wipe all WFP filters, restore open access |
| `list_activity` | — | `ActivityEntry[]` | Recent session audit log (newest first, max 100 entries) |
| `get_daily_history` | `{ days? }` | `DailyUsagePoint[]` | Contiguous daily download/upload totals (default 7, max 90 days) |
| `list_presets` | — | `DataSaverPreset[]` | Evaluate built-in Data Saver presets against discovered apps |
| `apply_preset` | `{ presetId, block }` | `PresetApplyResult` | Block or revert all apps matching a preset atomically |
| `get_app_icons` | `{ ids? }` | `Record<string, string>` | Cached `appId -> data:image/png;base64,...` map |
| `export_config_json` | — | `string` | Export versioned JSON backup of rules, caps, mode, and budget |
| `import_config_json` | `{ json }` | `ImportSummary` | Validate & merge a JSON backup, persist to SQLite, and sync WFP |
| `set_prompt_new_apps` | `{ enabled }` | `SystemOverview` | Enable/disable interactive new-app internet prompts |
| `list_pending_prompts` | — | `PendingAppPrompt[]` | List unresolved new-app prompts (newest first) |
| `resolve_app_prompt` | `{ appId, action }` | `AppEntry` | Resolve a prompt with `allow`, `block`, or dismiss (`inherit`) |
| `reveal_app_in_explorer` | `{ exePath }` | `void` | Open Windows Explorer highlighting the executable |
| `set_close_to_tray` | `{ enabled }` | `SystemOverview` | Whether the close button hides Gauge in the tray or quits it |
| `set_onboarding_done` | `{ done }` | `SystemOverview` | Finish first-run setup, or show it again |
| `quit_app` | — | `void` | Quit Gauge; the WFP session closes and blocking stops |
| `set_window_theme` | `{ theme }` | `void` | Sync native Windows 11 title bar to `"dark"` or `"light"` |
| `relaunch_as_admin` | — | `void` | Request Windows UAC elevation (`ShellExecuteW("runas")`) and exit non-elevated instance |

### Push Events (`listen`)

| Event | Payload | Frequency |
|---|---|---|
| `gauge:tick` | `TrafficTick` (`{ overview, apps }`) | Every 1 second |
| `gauge:new-app` | `PendingAppPrompt` | Emitted once when an unlisted app begins network activity while prompting is active |
