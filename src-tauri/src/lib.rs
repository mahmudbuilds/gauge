mod commands;

use std::sync::Mutex;

use commands::AppState;
use gauge_core::GaugeEngine;
use tauri::{
    Manager,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let engine = GaugeEngine::new();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // Register our thread-safe Rust engine so any #[tauri::command] can access it.
        .manage(AppState(Mutex::new(engine)))
        // Set up a Windows System Tray icon so Gauge behaves like a real desktop utility.
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "Open Gauge", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Gauge", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("gauge-tray")
                .tooltip("Gauge — Firewall & Data Manager")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => focus_main_window(app),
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
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;
            Ok(())
        })
        // Wire every IPC command the React frontend is allowed to invoke.
        .invoke_handler(tauri::generate_handler![
            commands::get_overview,
            commands::list_apps,
            commands::refresh_apps,
            commands::set_app_rule,
            commands::set_app_daily_cap,
            commands::set_firewall_enabled,
            commands::set_firewall_mode,
            commands::update_budget,
            commands::panic_reset,
            commands::list_activity,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gauge");
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
