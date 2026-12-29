mod commands;
mod instance;
mod tray;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use commands::AppState;
use gauge_core::{GaugeEngine, GaugeStore, NetworkMeter, ProcessScanner, WfpController};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    instance::wait_for_previous();
    let Some(instance) = instance::Instance::claim() else {
        return;
    };

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_for_setup = Arc::clone(&stop_flag);
    let stop_for_exit = Arc::clone(&stop_flag);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if tray::hide_on_close(window.app_handle()) {
                    api.prevent_close();
                }
            }
        })
        .setup(move |app| {
            // 1. Open SQLite database inside %LOCALAPPDATA%\Gauge\gauge.db
            let db_path = resolve_db_path(app);
            let mut engine = match GaugeStore::open(&db_path) {
                Ok(store) => GaugeEngine::new_with_store(store),
                Err(_) => GaugeEngine::new(),
            };

            // 2. Start live Windows ETW network meter (or adapter fallback if not elevated)
            let mut meter = NetworkMeter::start();
            engine.set_metering_status(meter.status(), meter.note());

            // 3. Open crash-safe dynamic WFP firewall session (or Preview mode if not elevated)
            let wfp = WfpController::open_live();
            engine.attach_wfp(wfp);

            // Start-up problems are shown in the window, so don't notify about them too.
            engine.take_new_alerts();

            let shared_engine = Arc::new(Mutex::new(engine));
            app.manage(AppState::new(Arc::clone(&shared_engine)));

            // 4. Tray icon, and a listener that reopens the window when Gauge is started again.
            let mut tray_status = tray::build(app)?;
            let open_handle = app.handle().clone();
            let _ = thread::Builder::new()
                .name("gauge-instance".to_string())
                .spawn(move || instance.listen(|| tray::show_main_window(&open_handle)));

            // 5. Spawn a 1-second background ticker that drains network bytes, persists
            //    to SQLite, refreshes running apps every 5s, and emits `gauge:tick` to React.
            let app_handle = app.handle().clone();
            let ticker_engine = Arc::clone(&shared_engine);
            let ticker_stop = Arc::clone(&stop_for_setup);
            let _ = thread::Builder::new()
                .name("gauge-ticker".to_string())
                .spawn(move || {
                    let mut last_tick = Instant::now();
                    let mut tick_count: u64 = 0;
                    let mut process_scanner = ProcessScanner::new();

                    while !ticker_stop.load(Ordering::Relaxed) {
                        // Sleep 1s in 100ms increments so shutdown is immediate.
                        for _ in 0..10 {
                            if ticker_stop.load(Ordering::Relaxed) {
                                break;
                            }
                            thread::sleep(Duration::from_millis(100));
                        }
                        if ticker_stop.load(Ordering::Relaxed) {
                            break;
                        }

                        let now = Instant::now();
                        let elapsed_secs = now.duration_since(last_tick).as_secs_f64();
                        last_tick = now;
                        tick_count += 1;

                        let sample = meter.drain_tick(elapsed_secs);
                        if tick_count % 60 == 0 {
                            meter.clear_pid_cache();
                        }

                        // Scan running Windows processes OUTSIDE `ticker_engine.lock()` so UI
                        // clicks and nav switches never stall waiting for `sysinfo`.
                        let scanned_apps = if tick_count % 5 == 0 {
                            Some(process_scanner.scan())
                        } else {
                            None
                        };

                        let (tick_payload, new_prompts, new_alerts) = {
                            match ticker_engine.lock() {
                                Ok(mut guard) => {
                                    if let Some(live) = scanned_apps {
                                        guard.merge_scanned_processes(live);
                                    }
                                    let tick = guard.apply_traffic_tick(
                                        sample.per_app_deltas,
                                        sample.newly_seen_apps,
                                        sample.system_fallback_rates,
                                        elapsed_secs,
                                    );
                                    let prompts = guard.take_new_prompts();
                                    (Some(tick), prompts, guard.take_new_alerts())
                                }
                                Err(_) => (None, Vec::new(), Vec::new()),
                            }
                        };

                        if let Some(payload) = tick_payload {
                            tray_status.update(&payload.overview);
                            // Nobody sees ticks while Gauge sits in the tray, so don't wake the UI.
                            let visible = app_handle
                                .get_webview_window("main")
                                .is_some_and(|window| window.is_visible().unwrap_or(true));
                            if visible {
                                let _ = app_handle.emit("gauge:tick", &payload);
                            }
                        }
                        tray::notify_if_unseen(&app_handle, &new_alerts, &new_prompts);
                        for prompt in new_prompts {
                            let _ = app_handle.emit("gauge:new-app", &prompt);
                        }
                    }

                    // Ensure Windows ETW session stops cleanly when Gauge exits.
                    meter.stop();
                });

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
            commands::get_daily_history,
            commands::list_presets,
            commands::apply_preset,
            commands::get_app_icons,
            commands::export_config_json,
            commands::import_config_json,
            commands::reveal_app_in_explorer,
            commands::set_prompt_new_apps,
            commands::set_close_to_tray,
            commands::set_onboarding_done,
            commands::quit_app,
            commands::list_pending_prompts,
            commands::resolve_app_prompt,
            commands::start_speed_test,
            commands::cancel_speed_test,
            commands::set_window_theme,
            commands::relaunch_as_admin,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Gauge");

    app.run(move |app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            stop_for_exit.store(true, Ordering::Relaxed);
            if let Some(state) = app_handle.try_state::<AppState>() {
                if let Ok(mut engine) = state.engine.lock() {
                    engine.shutdown_wfp();
                }
            }
        }
    });
}

fn resolve_db_path(app: &tauri::App) -> PathBuf {
    // Lets development builds run against a throwaway database.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("GAUGE_DATA_DIR") {
        return PathBuf::from(dir).join("gauge.db");
    }
    if let Ok(mut dir) = app.path().app_local_data_dir() {
        dir.push("gauge.db");
        return dir;
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let mut dir = PathBuf::from(local_app_data);
        dir.push("Gauge");
        dir.push("gauge.db");
        return dir;
    }
    PathBuf::from("gauge.db")
}
