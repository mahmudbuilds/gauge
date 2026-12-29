//! Tauri IPC commands exposed to the React frontend.
//!
//! Educational note — how frontend <-> Rust communication works in Tauri:
//! 1. Each function tagged with `#[tauri::command]` becomes callable from TypeScript
//!    via `invoke("command_name", { arg1, arg2 })`.
//! 2. Tauri injects `state: State<'_, AppState>` automatically so all commands and the
//!    1-second background ticker thread share one `Arc<Mutex<GaugeEngine>>`.
//! 3. Any return type implementing `serde::Serialize` is converted to JSON automatically.
//!    Returning `Result<T, String>` lets Rust surface clean error messages to the UI.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gauge_core::{
    ActivityEntry, AppEntry, DailyUsagePoint, DataBudgetConfig, DataSaverPreset, FirewallMode,
    GaugeEngine, IconCache, ImportSummary, PendingAppPrompt, PresetApplyResult, RuleAction,
    SystemOverview, run_short_speed_test,
};
use tauri::{AppHandle, Emitter, Manager, State, Theme};

/// Shared state wrapper registered with `tauri::Builder::manage(...)`.
pub struct AppState {
    pub engine: Arc<Mutex<GaugeEngine>>,
    pub icons: Mutex<IconCache>,
    pub speedtest_running: Arc<AtomicBool>,
    pub speedtest_cancel: Arc<AtomicBool>,
}

impl AppState {
    pub fn new(engine: Arc<Mutex<GaugeEngine>>) -> Self {
        Self {
            engine,
            icons: Mutex::new(IconCache::new()),
            speedtest_running: Arc::new(AtomicBool::new(false)),
            speedtest_cancel: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[tauri::command]
pub fn get_overview(state: State<'_, AppState>) -> Result<SystemOverview, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.overview())
}

#[tauri::command]
pub fn list_apps(state: State<'_, AppState>) -> Result<Vec<AppEntry>, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.list_apps())
}

#[tauri::command]
pub fn refresh_apps(state: State<'_, AppState>) -> Result<Vec<AppEntry>, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.refresh_processes();
    Ok(engine.list_apps())
}

#[tauri::command]
pub fn set_app_rule(
    id: String,
    action: RuleAction,
    state: State<'_, AppState>,
) -> Result<AppEntry, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.set_app_rule(&id, action)
}

#[tauri::command]
pub fn set_app_daily_cap(
    id: String,
    daily_cap_mb: Option<u64>,
    state: State<'_, AppState>,
) -> Result<AppEntry, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.set_app_daily_cap(&id, daily_cap_mb)
}

#[tauri::command]
pub fn set_firewall_enabled(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_firewall_enabled(enabled))
}

#[tauri::command]
pub fn set_firewall_mode(
    mode: FirewallMode,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_firewall_mode(mode))
}

#[tauri::command]
pub fn update_budget(
    config: DataBudgetConfig,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.update_budget(config))
}

#[tauri::command]
pub fn panic_reset(state: State<'_, AppState>) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.panic_reset())
}

#[tauri::command]
pub fn list_activity(state: State<'_, AppState>) -> Result<Vec<ActivityEntry>, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.recent_activity())
}

#[tauri::command]
pub fn get_daily_history(
    days: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<DailyUsagePoint>, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.daily_history(days.unwrap_or(7)))
}

#[tauri::command]
pub fn list_presets(state: State<'_, AppState>) -> Result<Vec<DataSaverPreset>, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.list_presets())
}

#[tauri::command]
pub fn apply_preset(
    preset_id: String,
    block: bool,
    state: State<'_, AppState>,
) -> Result<PresetApplyResult, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.apply_preset(&preset_id, block)
}

/// Returns cached PNG data URLs (`appId -> "data:image/png;base64,..."`) for executables
/// that embed a Windows icon. Apps without an embedded icon are omitted so the UI can
/// render a clean fallback monogram.
#[tauri::command]
pub fn get_app_icons(
    ids: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<HashMap<String, String>, String> {
    let pairs = {
        let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
        engine.resolve_exe_paths(&ids.unwrap_or_default())
    };
    let mut cache = state
        .icons
        .lock()
        .map_err(|_| "Icon cache lock poisoned".to_string())?;
    Ok(cache.get_or_extract_batch(&pairs))
}

#[tauri::command]
pub fn export_config_json(state: State<'_, AppState>) -> Result<String, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.export_config_json()
}

#[tauri::command]
pub fn import_config_json(
    json: String,
    state: State<'_, AppState>,
) -> Result<ImportSummary, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.import_config_json(&json)
}

/// Opens Windows Explorer with the executable file highlighted.
#[tauri::command]
pub fn reveal_app_in_explorer(exe_path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let path = std::path::Path::new(&exe_path);
        if !path.is_absolute() || !path.exists() {
            return Err(format!("Executable path not found on disk: {exe_path}"));
        }
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", exe_path))
            .spawn()
            .map_err(|e| format!("Failed to open Windows Explorer: {e}"))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = exe_path;
        Err("Reveal in Explorer is only supported on Windows.".to_string())
    }
}

#[tauri::command]
pub fn set_prompt_new_apps(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_prompt_new_apps(enabled))
}

/// Chooses whether the window's close button hides Gauge in the tray or quits it.
#[tauri::command]
pub fn set_close_to_tray(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_close_to_tray(enabled))
}

/// Records that first-run setup is finished, or asks for it to be shown again.
#[tauri::command]
pub fn set_onboarding_done(
    done: bool,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_onboarding_done(done))
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn list_pending_prompts(state: State<'_, AppState>) -> Result<Vec<PendingAppPrompt>, String> {
    let engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.list_pending_prompts())
}

#[tauri::command]
pub fn resolve_app_prompt(
    app_id: String,
    action: RuleAction,
    state: State<'_, AppState>,
) -> Result<AppEntry, String> {
    let mut engine = state.engine.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.resolve_app_prompt(&app_id, action)
}

/// Starts a bounded 5-second (max 10 MB) download speed test on a background thread,
/// streaming live `gauge:speedtest` progress events so data stays preserved.
#[tauri::command]
pub fn start_speed_test(
    duration_secs: Option<u8>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if state
        .speedtest_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A speed test is already running.".to_string());
    }

    state.speedtest_cancel.store(false, Ordering::SeqCst);
    let running_flag = Arc::clone(&state.speedtest_running);
    let cancel_flag = Arc::clone(&state.speedtest_cancel);

    std::thread::Builder::new()
        .name("gauge-speedtest".to_string())
        .spawn(move || {
            let _ = run_short_speed_test(duration_secs, cancel_flag, |progress| {
                let _ = app.emit("gauge:speedtest", &progress);
            });
            running_flag.store(false, Ordering::SeqCst);
        })
        .map_err(|e| {
            state.speedtest_running.store(false, Ordering::SeqCst);
            format!("Failed to start speed test thread: {e}")
        })?;

    Ok(())
}

/// Cancels an active 5-second speed test immediately.
#[tauri::command]
pub fn cancel_speed_test(state: State<'_, AppState>) -> Result<(), String> {
    state.speedtest_cancel.store(true, Ordering::SeqCst);
    Ok(())
}

/// Syncs the native Windows 11 title bar theme (`"dark"` | `"light"`) with the UI theme.
#[tauri::command]
pub fn set_window_theme(theme: String, app: AppHandle) -> Result<(), String> {
    let parsed = match theme.to_lowercase().as_str() {
        "light" => Theme::Light,
        _ => Theme::Dark,
    };
    if let Some(window) = app.get_webview_window("main") {
        window
            .set_theme(Some(parsed))
            .map_err(|e| format!("Failed to update native window theme: {e}"))?;
    }
    Ok(())
}

/// Relaunches Gauge with Windows UAC elevation ("Run as Administrator") so
/// kernel-level ETW per-app metering (and Phase 3 WFP filtering) can start.
#[tauri::command]
pub fn relaunch_as_admin(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::core::{PCWSTR, w};

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed to locate current executable: {e}"))?;
        let exe_wide: Vec<u16> = exe_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let args: Vec<u16> = format!("{} {}\0", crate::instance::WAIT_ARG, std::process::id())
            .encode_utf16()
            .collect();

        let result = unsafe {
            ShellExecuteW(
                HWND::default(),
                w!("runas"),
                PCWSTR(exe_wide.as_ptr()),
                PCWSTR(args.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };

        if result.0 <= 32 {
            return Err("Windows didn't give Gauge permission. You can try again any time.".to_string());
        }

        // Exit the non-elevated instance cleanly now that the elevated one is launching.
        app.exit(0);
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Administrator relaunch is only supported on Windows.".to_string())
    }
}
