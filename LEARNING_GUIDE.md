# Gauge — Developer & Learning Guide

Welcome to **Gauge**, your Windows firewall and data consumption manager built with **Rust + Tauri v2 + React**.

## 1. Project Map (Why Each Folder Exists)

```text
C:\gauge\
├── Cargo.toml                  # Rust workspace root (connects all Rust crates)
├── crates/
│   └── gauge-core/             # Pure Rust domain logic (NO Tauri/UI dependency!)
│       └── src/
│           ├── model.rs        # Data structures shared with the UI via serde JSON
│           ├── scanner.rs      # Reads live running Windows .exe processes
│           ├── storage.rs      # Local SQLite persistence (%LOCALAPPDATA%\Gauge\gauge.db)
│           ├── meter.rs        # Windows ETW kernel network byte counter + adapter fallback
│           ├── wfp.rs          # Dynamic Windows Filtering Platform (WFP) packet filter engine
│           ├── presets.rs      # Built-in Data Saver presets (telemetry, updaters, cloud sync, games)
│           ├── icons.rs        # Native Windows .exe icon extractor with in-memory PNG cache
│           ├── backup.rs       # Portable JSON config export & import
│           └── state.rs        # Firewall rules, budgets, cap enforcement, prompts + unit tests
├── src-tauri/                  # Thin desktop host (window, system tray, IPC commands)
│   ├── tauri.conf.json         # App name, window size, bundle metadata
│   └── src/
│       ├── lib.rs              # App startup, Mutex state registration, Windows tray icon
│       └── commands.rs         # `#[tauri::command]` functions called by React
└── src/                        # React + TypeScript + Tailwind frontend (runs in WebView2)
    ├── types.ts                # TypeScript interfaces matching Rust `model.rs`
    ├── api.ts                  # Typed wrapper around Tauri's `invoke()` bridge
    └── App.tsx                 # Main Gauge UI
```

## 2. How Rust and React Talk to Each Other (Tauri IPC)

1. In `crates/gauge-core/src/state.rs`, Rust owns the truth (`GaugeEngine`) and persists changes into SQLite (`storage.rs`).
2. In `src-tauri/src/lib.rs`, we store one engine inside `Arc<Mutex<GaugeEngine>>` so both IPC commands and the 1-second background ticker thread can share it safely.
3. **Request / Response (`invoke`):** Functions marked `#[tauri::command]` in `src-tauri/src/commands.rs` handle clicks like `set_app_rule` and `relaunch_as_admin`.
4. **Live Push Stream (`emit` / `listen`):** Every second, the Rust background thread drains `NetworkMeter`, updates `GaugeEngine`, and calls `app.emit("gauge:tick", &tick)`. React subscribes once via `listen("gauge:tick", ...)` so speeds update live without polling.

## 3. Useful Commands

Run from `C:\gauge`:

```powershell
# Run the Rust unit tests (fast — tests pure gauge-core logic without launching a window)
cargo test -p gauge-core

# Type-check and build the frontend
bun run build

# Launch the live Gauge desktop app with hot-reload
bun run tauri dev
```

## 4. Roadmap

- **Phase 1 (Done):** Rust workspace, live Windows `.exe` process scanner, rule & budget state machine, Windows system tray, and modern UI shell.
- **Phase 2 (Done):** Live per-app download/upload byte counting via Windows ETW (`meter.rs`), local SQLite persistence (`storage.rs`), 1-second `gauge:tick` Tauri event stream, 7-day history chart, and one-click Administrator relaunch.
- **Phase 3 (Done):** Real outbound + inbound IPv4/IPv6 packet filtering via **Windows Filtering Platform (WFP)** dynamic sessions (`wfp.rs`), automatic daily-cap enforcement with midnight unblock, and one-click Data Saver presets (`presets.rs`).
- **Phase 4 (Done):** Native `.exe` icon extraction (`icons.rs`), portable JSON config backup/import (`backup.rs`), interactive *"New app wants internet"* prompt queue (`gauge:new-app`), `reveal_app_in_explorer`, lock-free background `ProcessScanner`, and native Windows dark/light titlebar sync (`set_window_theme`).
- **Next (Optional):** Move `gauge-core` into a dedicated `crates/gauge-service` Windows Background Service for UAC-free UI startup.
