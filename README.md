# Gauge

**A free, lightweight Windows desktop firewall and data consumption manager built with Rust, Tauri v2, and React.**

Gauge is built as a clean, reliable replacement for `simplewall` — combining per-application network filtering with real-time per-app bandwidth metering, daily/monthly data caps, and a fast monochrome desktop interface.

---

## Features

### Firewall & Protection
- **Crash-safe Windows Filtering Platform (WFP):** Enforces outbound and inbound rules across IPv4 and IPv6 using a **dynamic WFP session** (`FWPM_SESSION_FLAG_DYNAMIC`). If Gauge exits, crashes, or is terminated, Windows automatically removes every Gauge filter so you can never get locked out of the internet.
- **Allowlist & Blocklist Modes:** Switch anytime between **Allow by default** (safest starting point — block noisy apps) and **Block by default** (strict `simplewall`-style allowlist).
- **Loopback & Self-Safety Built In:** Loopback traffic (`127.0.0.1` / `::1`) is always permitted at top priority so local dev servers and desktop IPC never break, and a two-step **Emergency reset** in Settings wipes all rules and restores open access immediately.
- **One-Click Data Saver Presets:** Pause common background bandwidth burners in one click — **Windows Telemetry**, **Background Auto-Updaters**, **Cloud Sync & Store**, and **Game Launchers** — with undo support.
- **One switch per app:** Every app has a single internet on/off switch. **Always allow** and daily limits are in the app's details, and Windows' own processes are listed separately.
- **Interactive New-App Prompts:** Get prompted whenever an unlisted executable tries to reach the internet — via live ETW traffic AND via **WFP drop events** (`FwpmNetEventSubscribe1`) in `Block by default` mode, so blocked apps raise a prompt even at 0 bytes transferred.
- **5-Second Data-Saving Speed Test:** Built-in WinHTTP download test hard-capped at **5 seconds** (or **10 MB**, whichever hits first) with instant cancel so you can check your line speed without burning metered data.

### Data Metering & Budgets
- **Live Per-App Traffic via Windows ETW:** Uses a dedicated Windows kernel network trace (`GaugeNetworkMonitor`) to measure TCP and UDP send/receive bytes per executable without colliding with Resource Monitor and without installing a custom kernel driver.
- **Automatic Non-Elevated Fallback:** Launching without Administrator rights still shows live PC-wide throughput via direct Win32 `GetIfTable2` adapter counters (resilient to VPN/antivirus filter drivers) and shows a one-click **Run as Administrator** banner to activate per-app ETW and live WFP filtering.
- **Daily & Monthly Budgets + Per-App Caps:** Track today's usage, monthly totals, and a 7-day history chart. Set individual daily MB caps per app and optionally **auto-block** apps that cross their cap until midnight.
- **Local SQLite Persistence:** Rules, budgets, and historical daily totals are stored locally in `%LOCALAPPDATA%\Gauge\gauge.db` (WAL mode) with automatic midnight rollover.

### Native Desktop Experience
- **First-run setup:** Four short steps cover your data plan, the tray icon, new-app notices and Administrator rights. Replay it from Settings.
- **Runs next to the clock:** Closing the window keeps Gauge in the notification area, with live usage in its tooltip and pause/quit in its menu. Limit warnings and new apps arrive as Windows notifications. Opening Gauge again brings back the running copy.
- **Monochrome Dark & Light Themes:** High-contrast black/white interface synced directly with the native Windows 11 title bar (`set_window_theme`) and zero white flash on startup.
- **Real Windows App Icons:** Extracts embedded `.exe` icons natively (`ExtractIconExW`) with an in-memory PNG cache and clean monogram fallbacks for headless system binaries.
- **Multi-Process Grouping:** Groups multi-process apps (Chrome, Edge, VS Code, Electron apps) by normalized executable path so each app has one clean rule.
- **Instant Navigation & Virtualized Lists:** Views stay alive across tab switches, rows are virtualized, and background process scanning runs lock-free outside the engine mutex so clicks never stall.
- **Portable Config Backup:** Export and import your rules, per-app caps, mode, and budget as a clean versioned JSON file, and reveal any executable directly in Windows Explorer.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + K` | Open command bar (search apps and actions) |
| `Ctrl + F` | Jump to Apps and focus search |
| `Ctrl + ,` | Open Settings |
| `Ctrl + 1` – `5` | Switch directly between Home, Apps, Limits, History, and Settings |

---

## Running Without vs. With Administrator Privileges

Windows requires Administrator privileges for both **ETW Kernel Network tracing** and **WFP packet filtering**. Gauge handles both modes cleanly:

| Capability | Standard User | Administrator |
|---|---|---|
| Live running Windows app discovery & grouping | Yes | Yes |
| Real `.exe` app icons & Explorer reveal | Yes | Yes |
| Configuring rules, caps, presets & SQLite persistence | Yes | Yes |
| Live PC-wide download/upload throughput | Yes (adapter counters) | Yes (per-app ETW) |
| Live per-app byte tracking & 7-day per-app totals | Prompts to elevate | **Active (ETW)** |
| Live packet blocking & daily-cap auto-blocking | Preview mode | **Active (WFP)** |

Click **Run as Administrator** inside Gauge (or start it from an elevated terminal) whenever you want live per-app ETW metering and WFP packet enforcement.

---

## Architecture

Gauge is structured as a **Rust Cargo workspace** so all core OS, storage, and firewall logic lives in a pure Rust crate (`gauge-core`) with zero dependency on Tauri or any UI framework:

```text
┌──────────────────────────────────────────────────────────────────┐
│  Frontend (src/) — React 19 + TypeScript + Tailwind CSS v4       │
│  Home · Apps · Limits · History · Settings · Ctrl+K Bar          │
└───────────────────────────────▲──────────────────────────────────┘
                                │  Tauri v2 IPC: invoke() commands
                                │  + live push events (gauge:tick, gauge:new-app)
┌───────────────────────────────▼──────────────────────────────────┐
│  Desktop Shell (src-tauri/) — Thin Tauri v2 Windows Host         │
│  Native window · System tray · Lock-free ticker · IconCache      │
└───────────────────────────────▲──────────────────────────────────┘
                                │  Cargo workspace dependency
┌───────────────────────────────▼──────────────────────────────────┐
│  Core Engine (crates/gauge-core/) — Pure Rust Crate              │
│  ProcessScanner · ETW NetworkMeter · Dynamic WfpController       │
│  SQLite GaugeStore · Data Saver Presets · Icon Extractor · Backup│
└──────────────────────────────────────────────────────────────────┘
```

### Project Layout

```text
gauge/
├── Cargo.toml                      # Cargo workspace root
├── crates/
│   └── gauge-core/                 # Pure Rust engine (no Tauri/UI dependency)
│       └── src/
│           ├── model.rs            # Serde JSON models shared with TypeScript
│           ├── scanner.rs          # Reusable ProcessScanner grouped by normalized .exe path
│           ├── storage.rs          # Bundled SQLite store (%LOCALAPPDATA%\Gauge\gauge.db)
│           ├── meter.rs            # Windows ETW kernel network meter + Win32 GetIfTable2 fallback
│           ├── wfp.rs              # Crash-safe dynamic WFP firewall + FwpmNetEventSubscribe1 drops
│           ├── presets.rs          # Built-in Data Saver presets
│           ├── icons.rs            # Windows .exe icon extractor (ExtractIconExW -> PNG)
│           ├── speedtest.rs        # Bounded 5-second (max 10 MB) WinHTTP speed test
│           ├── backup.rs           # Versioned portable JSON config export/import
│           └── state.rs            # GaugeEngine state machine, prompts, caps & unit tests
├── src-tauri/                      # Thin Tauri v2 desktop host
│   ├── tauri.conf.json             # Window settings, dark startup theme & bundle config
│   └── src/
│       ├── lib.rs                  # Startup wiring & lock-free 1s ticker
│       ├── tray.rs                 # Tray icon, close-to-tray & Windows notifications
│       ├── instance.rs             # Keeps Gauge to one running copy
│       └── commands.rs             # Typed #[tauri::command] IPC endpoints
├── src/                            # React + TypeScript + Tailwind frontend
│   ├── types.ts                    # TypeScript mirrors of Rust serde structs
│   ├── api.ts                      # Typed Tauri invoke() and listen() client
│   ├── App.tsx                     # Root desktop shell, shortcuts & state coordination
│   ├── views/                      # HomeView, AppsView, BudgetView, ActivityView, SettingsView
│   ├── components/                 # Onboarding, AppSheet, CommandPalette, instruments, UI
│   └── lib/                        # Native window hooks, icon loader, virtual rows, motion
├── scripts/
│   ├── vs-env.ps1                  # Loads MSVC linker & Windows SDK into PowerShell
│   ├── dev.ps1                     # Launches Vite HMR + Cargo directly (-Admin, -Embedded)
│   └── make-icons.py               # Generates Gauge's custom app & tray icon set
├── ARCHITECTURE.md                 # Deep-dive into WFP weights, ETW MOF layout, SQLite & IPC
├── LEARNING_GUIDE.md               # Beginner-friendly Rust + Tauri walkthrough
└── LICENSE                         # MIT License
```

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Core Engine** | Rust (Edition 2024), `windows` (WFP, ETW, IpHelper, WinHTTP, GDI, Shell, Security), `rusqlite` (bundled SQLite), `sysinfo`, `chrono`, `serde`, `serde_json`, `png`, `base64` |
| **Desktop Host** | Tauri v2 (Windows WebView2, native System Tray, `tauri-plugin-opener`, `tauri-plugin-notification`) |
| **Frontend UI** | React 19, TypeScript, Tailwind CSS v4, Vite, Lucide Icons |
| **Tooling** | Cargo, Bun |

---

## Getting Started (Windows)

### Prerequisites

- **Windows 10 / 11 (x64)** with Microsoft Edge WebView2 Runtime
- **Rust toolchain** (`rustup` / `cargo`, `x86_64-pc-windows-msvc`)
- **Visual Studio 2022+ or Build Tools for Visual Studio** with *Desktop development with C++* and Windows 10/11 SDK
- **Bun** (for installing frontend dependencies and running Vite)

### Clone, Test & Run

```powershell
# 1. Clone the repository
git clone https://github.com/mahmudbuilds/gauge.git
cd gauge

# 2. Install frontend dependencies
bun install

# 3. Load MSVC linker + Windows SDK paths into this PowerShell session (if link.exe isn't on PATH)
.\scripts\vs-env.ps1

# 4. Run the full Rust unit test suite (30 tests — fast, no desktop window required)
cargo test --workspace

# 5. Launch Gauge in development mode as Administrator (live ETW + live WFP blocking!)
.\scripts\dev.ps1 -Admin
```

### Additional Commands

```powershell
# Launch in standard (non-elevated) dev mode
.\scripts\dev.ps1

# Type-check and build the production frontend bundle into dist/
bun run build

# Run Gauge purely via Cargo using the prebuilt dist/ bundle (no Vite dev server needed)
.\scripts\dev.ps1 -Embedded

# Run debug builds against a throwaway SQLite directory
$env:GAUGE_DATA_DIR = "$env:TEMP\gauge-sandbox"; .\scripts\dev.ps1
```

### Troubleshooting on Windows

- **`error: linker 'link.exe' not found`:** Visual Studio doesn't add `link.exe` to your global `PATH`. Run `.\scripts\vs-env.ps1` once per terminal session (or launch via `.\scripts\dev.ps1`, which loads it automatically).
- **Prefer `.\scripts\dev.ps1` over `bun run tauri dev`:** The npm `@tauri-apps/cli` wrapper relies on a native `.node` addon that can exit silently under Bun on Windows. `.\scripts\dev.ps1` runs Vite and `cargo run -p gauge` directly.

---

## Privacy & Local Storage

- **100% local:** Gauge makes zero outbound network calls, collects no analytics, and requires no account.
- **Database location:** `%LOCALAPPDATA%\Gauge\gauge.db` (SQLite in WAL mode).
- **Portable backups:** Export or import rules and budgets anytime from Settings (`Ctrl + ,`).

---

## Roadmap

- [x] **Phase 1 — Foundation & UI Shell:** Cargo workspace, live Windows `.exe` scanner, rule/budget state machine, system tray, and desktop UI.
- [x] **Phase 2 — Live Data Metering & Persistence:** Windows ETW per-app byte tracking, adapter fallback, bundled SQLite storage, 7-day chart, and 1-second `gauge:tick` push events.
- [x] **Phase 3 — Real Firewall Enforcement (WFP):** Crash-safe dynamic WFP sessions (IPv4/IPv6, outbound/inbound), daily-cap auto-blocking with midnight unblock, and one-click Data Saver presets.
- [x] **Phase 4 — Prompts, Icons, Backup & Native Polish:** Native `.exe` icons, JSON config export/import, interactive new-app prompts, `Ctrl+K` command bar, lock-free background scanning, and dark/light Windows titlebar sync.
- [ ] **Phase 5 (Next) — Release Installer & Optional Background Service:** Standalone `.msi`/`.exe` installer plus an optional `crates/gauge-service` Windows Background Service so Gauge protects your PC from login without UAC prompts.

---

## Documentation

- [LEARNING_GUIDE.md](LEARNING_GUIDE.md) — Beginner-friendly walkthrough of Rust, Tauri IPC, and how Gauge works under the hood.
- [ARCHITECTURE.md](ARCHITECTURE.md) — Technical reference covering WFP filter weights, ETW MOF parsing, SQLite schema, and every IPC command/event.

## License

Released under the [MIT License](LICENSE).
