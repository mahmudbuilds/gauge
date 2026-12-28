# Gauge

**A free, modern, lightweight Windows firewall and data consumption manager built with Rust, Tauri v2, and React.**

Gauge is designed as a clean, reliable alternative to `simplewall` — pairing per-application network control with built-in daily/monthly data budgeting so you can stop background apps from quietly burning through your bandwidth or mobile hotspot.

> **Project Status — Phase 4 (Full Feature Stack Live)**
> Gauge now includes live Windows `.exe` icon extraction, real-time per-app **ETW** traffic metering, crash-safe dynamic **WFP** firewall enforcement (IPv4 + IPv6, outbound + inbound), automatic daily-cap blocking with midnight unblock, local **SQLite** persistence, one-click **Data Saver presets**, portable JSON config export/import, interactive **"New app wants internet"** prompts, native Windows dark/light titlebar sync, and a lock-free background process scanner.

---

## Why Gauge?

- **Built to never lock you out:** Planned firewall enforcement uses **WFP dynamic sessions** (auto-removed by Windows if the app ever crashes or closes unexpectedly) plus a two-step **Emergency Reset** safety hatch.
- **No custom kernel drivers:** Relies on built-in Windows OS APIs — **WFP** for per-app filtering and **ETW** for per-app network byte tracking.
- **Data-budget first:** Set PC-wide daily/monthly GB limits and per-app daily MB caps instead of guessing what ate your hotspot data.
- **Lightweight desktop footprint:** Runs native Rust on the backend and Windows' built-in **WebView2** on the frontend — no bundled Chromium browser eating hundreds of megabytes of RAM.
- **Clean multi-process grouping:** Browsers and Electron apps spawn dozens of PIDs; Gauge groups processes by normalized `.exe` path so you manage one clear rule per app.

---

## Architecture

Gauge is organized as a **Cargo workspace** so core OS and domain logic stays completely decoupled from the desktop UI:

```text
┌─────────────────────────────────────────────────────────────┐
│  Frontend (src/) — React 19 + TypeScript + Tailwind CSS v4  │
│  Overview · Applications · Data Budget · Activity           │
└──────────────────────────────▲──────────────────────────────┘
                               │  Tauri v2 IPC (invoke / serde JSON)
┌──────────────────────────────▼──────────────────────────────┐
│  Desktop Shell (src-tauri/) — Thin Tauri v2 Host            │
│  Native window · Windows System Tray · Mutex<GaugeEngine>   │
└──────────────────────────────▲──────────────────────────────┘
                               │  Rust workspace dependency
┌──────────────────────────────▼──────────────────────────────┐
│  Core Engine (crates/gauge-core/) — Pure Rust Crate         │
│  Process Scanner · ETW Network Meter · SQLite Persistence   │
│  WFP Dynamic Firewall (Phase 3) · Data Saver Presets        │
└─────────────────────────────────────────────────────────────┘
```

### Project Layout

```text
gauge/
├── Cargo.toml                 # Cargo workspace root
├── crates/
│   └── gauge-core/            # Pure Rust domain logic, process scanner, rules & unit tests
│       └── src/
│           ├── model.rs       # Shared serde models (AppEntry, FirewallMode, TrafficTick)
│           ├── scanner.rs     # Live Windows process discovery grouped by normalized .exe path
│           ├── storage.rs     # Local SQLite persistence for rules, budgets & daily usage
│           ├── meter.rs       # Windows ETW kernel network meter + non-elevated adapter fallback
│           ├── wfp.rs         # Crash-safe dynamic Windows Filtering Platform (WFP) controller
│           ├── presets.rs     # Curated one-click Data Saver presets (telemetry, updaters, sync, games)
│           ├── icons.rs       # Native Windows .exe icon extractor (ExtractIconExW -> cached PNG)
│           ├── backup.rs      # Versioned portable JSON config export & import
│           └── state.rs       # GaugeEngine state machine, prompts, cap enforcement & unit tests
├── src-tauri/                 # Thin Tauri v2 Windows host
│   ├── tauri.conf.json        # Window configuration & bundle settings
│   └── src/
│       ├── lib.rs             # App initialization, Mutex state & Windows system tray
│       └── commands.rs        # Typed #[tauri::command] IPC endpoints
├── src/                       # React + TypeScript + Tailwind frontend
│   ├── types.ts               # TypeScript types mirroring Rust models
│   ├── api.ts                 # Typed Tauri invoke() client
│   └── App.tsx                # Main desktop UI
├── scripts/
│   ├── vs-env.ps1             # Wires MSVC linker & Windows SDK into the current PowerShell session
│   └── dev.ps1                # Starts Vite HMR + Cargo debug app directly
└── LEARNING_GUIDE.md          # Beginner-friendly walkthrough of the workspace & Tauri IPC
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Backend & Core Engine** | Rust (Edition 2024), `serde`, `sysinfo` |
| **Desktop Host** | Tauri v2 (Windows WebView2, native System Tray) |
| **Frontend UI** | React 19, TypeScript, Tailwind CSS v4, Vite, Lucide Icons |
| **Package Manager** | Bun |

---

## Getting Started (Windows)

### Prerequisites

- **Windows 10 / 11 (x64)** with Microsoft Edge WebView2 Runtime
- **Rust toolchain** (`rustup` / `cargo`, `x86_64-pc-windows-msvc`)
- **Visual Studio 2022+ or Build Tools for Visual Studio** with *Desktop development with C++* & Windows 10/11 SDK
- **Bun** (for frontend dependencies and Vite)

### Setup & Run

```powershell
# 1. Clone the repository
git clone https://github.com/mahmudbuilds/gauge.git
cd gauge

# 2. Install frontend dependencies
bun install

# 3. Load MSVC + Windows SDK tools into your PowerShell session (if link.exe isn't on PATH)
.\scripts\vs-env.ps1

# 4. Run the pure Rust unit tests
cargo test -p gauge-core

# 5. Launch the Gauge desktop app in development mode (Vite HMR + Cargo)
.\scripts\dev.ps1
```

### Other Useful Commands

```powershell
# Type-check and build the frontend bundle into dist/
bun run build

# Launch Gauge directly from the prebuilt dist/ bundle (no Vite dev server required)
.\scripts\dev.ps1 -Embedded
```

---

## Roadmap

- [x] **Phase 1 — Foundation & UI Shell**
  - Cargo workspace (`gauge-core` + `src-tauri`)
  - Live Windows `.exe` process scanner with multi-process grouping
  - `AllowByDefault` / `BlockByDefault` modes, per-app Allow/Block/Auto rules, per-app daily MB caps, global daily/monthly GB budgets, activity log, and Emergency Reset
  - Native Windows system tray (`Open Gauge` / `Quit Gauge`)
  - Modern React + Tailwind UI (Overview, Applications, Data Budget, Activity)
- [x] **Phase 2 — Live Per-App Data Metering & Persistence**
  - Real-time TCP/UDP byte accounting via Windows **ETW** (`GaugeNetworkMonitor` system logger) with non-elevated PC-wide adapter fallback and one-click UAC elevation
  - Live upload/download speeds pushed to the UI every second via `gauge:tick` Tauri events
  - Local **SQLite** database (`%LOCALAPPDATA%\Gauge\gauge.db`) with midnight rollover and a 7-day usage history chart
- [x] **Phase 3 — Real Firewall Enforcement (WFP)**
  - Per-app outbound & inbound (IPv4 + IPv6) filtering using **Windows Filtering Platform (WFP)** dynamic sessions with loopback bypass, atomic transactions, and automatic kernel cleanup on exit/crash
  - Automatic WFP enforcement for per-app daily MB caps (`autoBlockOnCap`) with midnight auto-unblock
  - One-click **Data Saver presets** (`telemetry`, `updaters`, `cloud-sync`, `game-launchers`) exposed via `list_presets` / `apply_preset`
- [x] **Phase 4 — Prompts, Icons, Backup & Native Desktop Polish**
  - Native Windows `.exe` icon extraction (`ExtractIconExW` -> cached 32×32 PNG via `get_app_icons`)
  - Interactive *"New app wants internet"* prompt queue (`gauge:new-app` event + `list_pending_prompts` / `resolve_app_prompt`)
  - Portable JSON rule & budget backup (`export_config_json` / `import_config_json`) + `reveal_app_in_explorer`
  - Lock-free background process scanner (`ProcessScanner`) and native Windows 11 dark/light titlebar sync (`set_window_theme`)
- [ ] **Next — Optional Windows Background Service (`crates/gauge-service`)**
  - Split `gauge-core` into an elevated background service so the desktop UI opens with zero UAC prompts

---

## Documentation

New to Rust or Tauri? Check out [LEARNING_GUIDE.md](LEARNING_GUIDE.md) for a guided tour of how the Cargo workspace, `Mutex` state, `serde` serialization, and Tauri IPC fit together.

## License

Released under the [MIT License](LICENSE).
