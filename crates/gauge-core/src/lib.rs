//! `gauge-core`: Core domain logic for the Gauge Windows firewall & data manager.
//!
//! Notice how this crate does NOT import `tauri`. Keeping core logic decoupled
//! from the UI framework is a classic Rust best practice:
//! - Faster compile times and instant `cargo test` runs
//! - Clean separation between "what Gauge does" and "how Windows displays it"
//! - Makes it easy to share this exact crate with a Windows Background Service later.

pub mod backup;
pub mod icons;
pub mod meter;
pub mod model;
pub mod presets;
pub mod scanner;
pub mod speedtest;
pub mod state;
pub mod storage;
pub mod wfp;

pub use backup::{BackupAppRule, GaugeConfigBackup, ImportSummary};
pub use icons::{IconCache, extract_icon_data_url};
pub use meter::{MeterSample, NetworkMeter};
pub use model::{
    ActivityEntry, ActivityKind, AppEntry, DailyUsagePoint, DataBudgetConfig, EngineStage,
    FirewallMode, MeteringStatus, PendingAppPrompt, RuleAction, SystemOverview, TrafficTick,
};
pub use presets::{DataSaverPreset, PresetApplyResult};
pub use scanner::{ProcessScanner, ScannedApp};
pub use speedtest::{SpeedTestProgress, run_short_speed_test};
pub use state::GaugeEngine;
pub use storage::GaugeStore;
pub use wfp::{
    FirewallBackendStatus, FirewallPolicyPlan, WfpController, WfpSyncReport, is_process_elevated,
};
