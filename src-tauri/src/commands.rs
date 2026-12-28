//! Tauri IPC commands exposed to the React frontend.
//!
//! Educational note — how frontend <-> Rust communication works in Tauri:
//! 1. Each function tagged with `#[tauri::command]` becomes callable from TypeScript
//!    via `invoke("command_name", { arg1, arg2 })`.
//! 2. Tauri injects `state: State<'_, Mutex<GaugeEngine>>` automatically so all
//!    commands share one thread-safe instance of our Rust engine.
//! 3. Any return type implementing `serde::Serialize` is converted to JSON automatically.
//!    Returning `Result<T, String>` lets Rust surface clean error messages to the UI.

use std::sync::Mutex;

use gauge_core::{
    ActivityEntry, AppEntry, DataBudgetConfig, FirewallMode, GaugeEngine, RuleAction,
    SystemOverview,
};
use tauri::State;

/// Shared state wrapper registered with `tauri::Builder::manage(...)`.
pub struct AppState(pub Mutex<GaugeEngine>);

#[tauri::command]
pub fn get_overview(state: State<'_, AppState>) -> Result<SystemOverview, String> {
    let engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.overview())
}

#[tauri::command]
pub fn list_apps(state: State<'_, AppState>) -> Result<Vec<AppEntry>, String> {
    let engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.list_apps())
}

#[tauri::command]
pub fn refresh_apps(state: State<'_, AppState>) -> Result<Vec<AppEntry>, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.refresh_processes();
    Ok(engine.list_apps())
}

#[tauri::command]
pub fn set_app_rule(
    id: String,
    action: RuleAction,
    state: State<'_, AppState>,
) -> Result<AppEntry, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.set_app_rule(&id, action)
}

#[tauri::command]
pub fn set_app_daily_cap(
    id: String,
    daily_cap_mb: Option<u64>,
    state: State<'_, AppState>,
) -> Result<AppEntry, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    engine.set_app_daily_cap(&id, daily_cap_mb)
}

#[tauri::command]
pub fn set_firewall_enabled(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_firewall_enabled(enabled))
}

#[tauri::command]
pub fn set_firewall_mode(
    mode: FirewallMode,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.set_firewall_mode(mode))
}

#[tauri::command]
pub fn update_budget(
    config: DataBudgetConfig,
    state: State<'_, AppState>,
) -> Result<SystemOverview, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.update_budget(config))
}

#[tauri::command]
pub fn panic_reset(state: State<'_, AppState>) -> Result<SystemOverview, String> {
    let mut engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.panic_reset())
}

#[tauri::command]
pub fn list_activity(state: State<'_, AppState>) -> Result<Vec<ActivityEntry>, String> {
    let engine = state.0.lock().map_err(|_| "Engine lock poisoned".to_string())?;
    Ok(engine.recent_activity())
}
