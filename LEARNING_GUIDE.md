# Gauge — Developer & Learning Guide

Welcome to **Gauge**! This guide explains *how* and *why* the codebase is structured the way it is, written specifically for anyone learning **Rust**, **Tauri v2**, and **Windows desktop systems programming**.

---

## 1. Why Split the Project Into 3 Layers?

Instead of putting all Rust code inside `src-tauri`, Gauge uses a **Cargo Workspace** (`Cargo.toml` at the root):

```text
C:\gauge\
├── Cargo.toml                  # Connects the two Rust crates into one workspace
├── crates/gauge-core/          # Layer 1: Pure Rust brain (ZERO Tauri or UI imports!)
│   └── src/
│       ├── model.rs            # Shared structs serialized to/from camelCase JSON
│       ├── scanner.rs          # Live Windows process discovery (ProcessScanner)
│       ├── storage.rs          # Bundled SQLite database (%LOCALAPPDATA%\Gauge\gauge.db)
│       ├── meter.rs            # Real-time Windows ETW byte counter + Win32 GetIfTable2 fallback
│       ├── wfp.rs              # Crash-safe dynamic WFP engine + FwpmNetEventSubscribe1 drops
│       ├── presets.rs          # Curated one-click Data Saver presets
│       ├── icons.rs            # Native Windows .exe icon extractor + PNG cache
│       ├── speedtest.rs        # Bounded 5-second (max 10 MB) WinHTTP speed test
│       ├── backup.rs           # Portable JSON backup/restore
│       └── state.rs            # GaugeEngine state machine + unit tests
├── src-tauri/                  # Layer 2: Thin Windows desktop shell (Tauri v2)
│   ├── tauri.conf.json         # Window size, dark initial theme, bundle metadata
│   └── src/
│       ├── lib.rs              # Startup, lock-free 1s background ticker
│       ├── tray.rs             # Tray icon, hide-on-close & Windows notifications
│       ├── instance.rs         # Cross-elevation single-instance guard (--wait-for-pid)
│       └── commands.rs         # #[tauri::command] IPC endpoints called by React
└── src/                        # Layer 3: React + TypeScript + Tailwind UI (WebView2)
    ├── types.ts                # TypeScript mirrors of Rust model.rs
    ├── api.ts                  # Typed invoke() & listen() bridge
    ├── App.tsx                 # Root shell, keyboard shortcuts & state
    ├── views/                  # HomeView, AppsView, BudgetView, ActivityView, SettingsView
    ├── components/             # Onboarding, AppSheet, CommandPalette, instruments
    └── lib/                    # Native window hooks, virtualized rows, icon loader
```

**Why this separation pays off:**
1. **Fast unit tests:** `cargo test --workspace` compiles and runs 30 tests in milliseconds without opening a desktop window.
2. **Safe testing of OS features:** Policy planning (`compile_firewall_plan`), ETW packet parsing (`parse_kernel_network_event`), SQLite persistence (`open_in_memory`), and icon PNG encoding are all tested in pure Rust without mutating your live Windows firewall.
3. **Future-proof:** Moving the engine into a Windows Background Service later only requires adding `crates/gauge-service` that imports `gauge-core`.

---

## 2. Five Core Rust Concepts Used in Gauge

If you're reading the Rust code to learn, keep an eye out for these five patterns:

1. **`#[serde(rename_all = "camelCase")]` (`model.rs`):**
   Rust convention uses `snake_case` (`daily_cap_mb`), while TypeScript uses `camelCase` (`dailyCapMb`). `serde` translates field names automatically whenever data crosses the Tauri IPC bridge.
2. **`Option<T>` and `Result<T, E>` (no `null`, no exceptions):**
   - A per-app data limit is `Option<u64>` — either `Some(500)` or `None`.
   - Commands that can fail return `Result<AppEntry, String>`. Tauri automatically rejects the JS Promise with that error string if Rust returns `Err(...)`.
3. **`Arc<Mutex<GaugeEngine>>` (`src-tauri/src/lib.rs`):**
   Both UI clicks (Tauri commands) and the 1-second background traffic thread need access to `GaugeEngine`.
   - `Arc` (*Atomic Reference Counted*) lets multiple threads safely share ownership of the same engine.
   - `Mutex` guarantees only one thread mutates the engine at a time.
4. **Never do slow I/O while holding a `Mutex`!**
   Notice two places we intentionally keep slow work *outside* `engine.lock()`:
   - `ProcessScanner::scan()` walks the Windows process table **before** locking `engine` to merge the result (`merge_scanned_processes`).
   - `IconCache` has its own separate `Mutex<IconCache>` so reading `.exe` icons from disk never stalls the 1-second traffic ticker or UI clicks.
5. **RAII & `Drop` for OS cleanup (`meter.rs`, `wfp.rs`):**
   In Rust, implementing `Drop` runs cleanup automatically when a value goes out of scope. Both `EtwSessionHandle` and `DynamicWfpSession` close their Windows kernel handles inside `Drop`, preventing leaked ETW traces or lingering firewall handles.

---

## 3. Tracing Two Real Flows End-to-End

### Flow A — User clicks "Block" (Request / Response via `invoke`)

```text
1. React UI (src/views/AppsView.tsx -> src/App.tsx)
   User clicks "Block" on an app row
      │ calls gaugeApi.setAppRule(app.id, "block")
      ▼
2. TypeScript Bridge (src/api.ts)
   invoke("set_app_rule", { id: "c:\\...\\updater.exe", action: "block" })
      │ Tauri serializes arguments to JSON over WebView2 IPC
      ▼
3. Tauri Command (src-tauri/src/commands.rs)
   set_app_rule() locks AppState.engine briefly
      ▼
4. Pure Rust Engine (crates/gauge-core/src/state.rs)
   ├─ updates rules HashMap
   ├─ saves rule to SQLite (storage.rs)
   ├─ compiles FirewallPolicyPlan & syncs WFP atomically (wfp.rs)
   └─ returns Ok(updated AppEntry)
      │ Tauri serializes AppEntry back to camelCase JSON
      ▼
5. React UI updates the row immediately
```

### Flow B — Live 1-Second Traffic Update (Push Stream via `emit` / `listen`)

```text
1. Background Thread ("gauge-ticker" in src-tauri/src/lib.rs)
   Every 1 second:
   ├─ drains per-PID bytes from Windows ETW (meter.rs)
   ├─ every 5s, scans running Windows processes OUTSIDE the engine lock (scanner.rs)
   ├─ locks GaugeEngine briefly -> apply_traffic_tick()
   │    ├─ updates live speeds & today's/month's totals
   │    ├─ writes deltas to SQLite in one transaction
   │    ├─ checks daily-cap auto-blocking (syncs WFP if a cap was crossed)
   │    └─ queues any new-app prompts
   └─ calls app.emit("gauge:tick", &tick)  (+ "gauge:new-app" if any)
      ▼
2. React UI (src/App.tsx)
   Subscribed once via gaugeApi.onTrafficTick(...)
   -> updates throughput waveform, speeds, and usage bars with zero polling!
```

---

## 4. How Gauge Works With Zero Kernel Drivers

Traditional firewalls often install signed `.sys` kernel drivers (hard to build, expensive to sign, and a single bug causes a Blue Screen of Death). Gauge avoids kernel drivers completely by using two built-in Windows OS subsystems:

- **ETW (`meter.rs`) for Measuring Bytes:**
  Windows' kernel already emits TCP/UDP send & receive events with `(PID, byte_size)`. Gauge opens a dedicated real-time system logger named `"GaugeNetworkMonitor"`, listens on a background thread, maps PIDs to `.exe` paths, and sums bytes per app.
- **WFP (`wfp.rs`) for Blocking Packets:**
  Windows Filtering Platform is the same built-in engine used by Windows Firewall and `simplewall`. Gauge opens a **dynamic session** (`FWPM_SESSION_FLAG_DYNAMIC`) and installs filters by executable path (`FwpmGetAppIdFromFileName0`). Because the session is dynamic, Windows guarantees automatic cleanup if Gauge ever crashes.

---

## 5. Everyday Developer Commands (Windows PowerShell)

Run all commands from `C:\gauge`:

```powershell
# Load MSVC link.exe + Windows SDK paths into this PowerShell session
.\scripts\vs-env.ps1

# Run all 30 Rust unit tests across both crates
cargo test --workspace

# Check both Rust crates without linking a full binary
cargo check --workspace

# Type-check and build the React + TypeScript frontend into dist/
bun run build

# Launch Gauge as Administrator (live ETW + live WFP blocking!)
.\scripts\dev.ps1 -Admin

# Launch in standard user mode (non-elevated)
.\scripts\dev.ps1

# Launch Gauge from the prebuilt dist/ bundle (no Vite dev server)
.\scripts\dev.ps1 -Embedded
```

For lower-level implementation details (exact WFP filter weights, ETW GUIDs/opcodes, SQLite schema, and the full IPC command table), see [ARCHITECTURE.md](ARCHITECTURE.md).
