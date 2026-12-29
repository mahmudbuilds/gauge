//! The Gauge icon in the Windows notification area (next to the clock), and the Windows
//! notifications Gauge sends while its window is out of sight.

use gauge_core::{ActivityEntry, PendingAppPrompt, SystemOverview};
use tauri::{
    AppHandle, Emitter, Manager, Wry,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_notification::NotificationExt;

use crate::commands::AppState;

/// Keeps the tray's tooltip and menu in step with the engine.
pub struct TrayStatus {
    icon: TrayIcon<Wry>,
    protection: MenuItem<Wry>,
    shown_enabled: Option<bool>,
}

impl TrayStatus {
    /// Call without holding the engine lock: these calls wait for the main thread.
    pub fn update(&mut self, overview: &SystemOverview) {
        let _ = self.icon.set_tooltip(Some(tooltip(overview)));
        if self.shown_enabled != Some(overview.firewall_enabled) {
            self.shown_enabled = Some(overview.firewall_enabled);
            let _ = self.protection.set_text(protection_label(overview.firewall_enabled));
        }
    }
}

pub fn build(app: &tauri::App) -> tauri::Result<TrayStatus> {
    let open = MenuItem::with_id(app, "open", "Open Gauge", true, None::<&str>)?;
    let protection =
        MenuItem::with_id(app, "protection", protection_label(true), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Gauge", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &protection,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("gauge-tray")
        .tooltip("Gauge")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "protection" => toggle_protection(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    Ok(TrayStatus {
        icon: builder.build(app)?,
        protection,
        shown_enabled: None,
    })
}

pub fn show_main_window(app: &AppHandle) {
    // Ticks pause while hidden, so refresh the numbers before anyone sees them.
    emit_snapshot(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_protection(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut engine) = state.engine.lock() {
            let enabled = engine.overview().firewall_enabled;
            engine.set_firewall_enabled(!enabled);
        }
    }
    emit_snapshot(app);
}

fn emit_snapshot(app: &AppHandle) {
    let snapshot = app
        .try_state::<AppState>()
        .and_then(|state| state.engine.lock().ok().map(|engine| engine.snapshot()));
    if let Some(snapshot) = snapshot {
        let _ = app.emit("gauge:tick", &snapshot);
    }
}

/// Handles the window's close button. Returns true if Gauge stays running in the tray.
pub fn hide_on_close(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let first_time = match state.engine.lock() {
        Ok(mut engine) if engine.close_to_tray() => engine.claim_tray_hint(),
        _ => return false,
    };
    let hidden = app
        .get_webview_window("main")
        .is_some_and(|window| window.hide().is_ok());
    if hidden && first_time {
        notify(
            app,
            "Gauge is still running",
            "Find it next to the clock. Right-click its icon to quit.",
        );
    }
    hidden
}

/// Turns alerts and new-app questions into Windows notifications while nobody can see the window.
pub fn notify_if_unseen(app: &AppHandle, alerts: &[ActivityEntry], prompts: &[PendingAppPrompt]) {
    if alerts.is_empty() && prompts.is_empty() {
        return;
    }
    let watching = app.get_webview_window("main").is_some_and(|window| {
        window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
    });
    if watching {
        return;
    }
    for alert in alerts {
        notify(app, &alert.subject, &alert.detail);
    }
    if let Some((title, body)) = prompt_message(prompts) {
        notify(app, &title, &body);
    }
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// One notification per batch, so a busy start-up doesn't bury the screen.
fn prompt_message(prompts: &[PendingAppPrompt]) -> Option<(String, String)> {
    let first = prompts.first()?;
    let title = match prompts.len() {
        1 => format!("{} is using the internet", first.name),
        n => format!("{n} new apps are using the internet"),
    };
    Some((title, "Open Gauge to allow or block.".to_string()))
}

fn protection_label(enabled: bool) -> &'static str {
    if enabled {
        "Pause protection"
    } else {
        "Resume protection"
    }
}

fn tooltip(overview: &SystemOverview) -> String {
    let paused = if overview.firewall_enabled {
        ""
    } else {
        " (paused)"
    };
    format!(
        "Gauge{paused}\n{} used today\nDown {}/s, up {}/s",
        format_bytes(overview.total_bytes_today),
        format_bytes(overview.rate_down_bps),
        format_bytes(overview.rate_up_bps),
    )
}

/// Same rounding as `formatBytes` in `src/api.ts`.
fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 || value >= 10.0 {
        format!("{value:.0} {}", UNITS[unit])
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(name: &str) -> PendingAppPrompt {
        PendingAppPrompt {
            app_id: name.to_lowercase(),
            name: name.to_string(),
            exe_name: String::new(),
            exe_path: String::new(),
            first_seen_ms: 0,
            bytes_observed: 0,
        }
    }

    #[test]
    fn formats_bytes_like_the_ui() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(1536), "1.5 KB");
        assert_eq!(format_bytes(42 * 1024 * 1024), "42 MB");
    }

    #[test]
    fn several_new_apps_share_one_notification() {
        assert!(prompt_message(&[]).is_none());
        let one = prompt_message(&[prompt("Steam")]).unwrap();
        assert_eq!(one.0, "Steam is using the internet");
        let two = prompt_message(&[prompt("Steam"), prompt("Zoom")]).unwrap();
        assert_eq!(two.0, "2 new apps are using the internet");
    }
}
