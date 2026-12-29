use serde::{Deserialize, Serialize};

/// Controls what happens to apps that don't have an explicit Allow/Block rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FirewallMode {
    /// Safest default: apps can connect unless you explicitly block them (Blocklist).
    AllowByDefault,
    /// Strict `simplewall`-style mode: apps are blocked unless you explicitly allow them (Allowlist).
    BlockByDefault,
}

/// Per-executable firewall decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleAction {
    /// Follow the global `FirewallMode` (no custom override).
    Inherit,
    /// Always allow network access for this executable.
    Allow,
    /// Always block network access for this executable.
    Block,
}

/// Indicates which OS enforcement layer is currently wired in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineStage {
    /// Phase 1: Real Windows process discovery + rule/budget state in Rust.
    /// WFP packet filtering and ETW byte accounting connect in Phases 2–3.
    Preview,
    /// Phase 3+: Live Windows Filtering Platform (WFP) dynamic session active.
    ActiveWfp,
}

/// Represents a unique executable (`.exe`) discovered on this Windows machine.
///
/// Grouping by normalized executable path (rather than individual PIDs) avoids
/// duplicate entries for multi-process apps like Chrome, Edge, or VS Code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    /// Stable normalized identifier (lowercase full executable path).
    pub id: String,
    /// Clean human-readable name (e.g., "Chrome", "Code", "Spotify").
    pub name: String,
    /// Original executable file name (e.g., "chrome.exe").
    pub exe_name: String,
    /// Full Windows path to the executable.
    pub exe_path: String,
    /// Number of currently running instances of this executable.
    pub process_count: usize,
    /// Whether at least one process of this executable is currently running.
    pub is_running: bool,
    /// Explicit rule override (`Inherit`, `Allow`, or `Block`).
    pub rule: RuleAction,
    /// Effective decision right now, combining `firewall_enabled`, `firewall_mode`, and `rule`.
    pub effective_allowed: bool,
    /// Bytes downloaded today (populated by ETW in Phase 2).
    pub download_bytes_today: u64,
    /// Bytes uploaded today (populated by ETW in Phase 2).
    pub upload_bytes_today: u64,
    /// Live download speed in bytes/sec (populated by ETW in Phase 2).
    pub rate_down_bps: u64,
    /// Live upload speed in bytes/sec (populated by ETW in Phase 2).
    pub rate_up_bps: u64,
    /// Optional per-app daily data cap in megabytes (MB).
    pub daily_cap_mb: Option<u64>,
    /// True when `daily_cap_mb` is configured and today's usage has reached or exceeded it.
    pub cap_exceeded: bool,
}

/// Global PC data consumption budget settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataBudgetConfig {
    /// Monthly total data allowance in gigabytes (GB).
    pub monthly_cap_gb: f64,
    /// Daily target data allowance in gigabytes (GB).
    pub daily_cap_gb: f64,
    /// Percentage threshold (1..=100) at which Gauge warns you.
    pub warn_at_percent: u8,
    /// Whether to automatically block non-essential apps when the cap is reached.
    pub auto_block_on_cap: bool,
}

impl Default for DataBudgetConfig {
    fn default() -> Self {
        Self {
            monthly_cap_gb: 100.0,
            daily_cap_gb: 5.0,
            warn_at_percent: 80,
            auto_block_on_cap: false,
        }
    }
}

/// Indicates whether live per-app network byte metering is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MeteringStatus {
    /// Windows ETW Kernel Network trace is active and measuring per-app traffic live.
    ActiveEtw,
    /// Gauge is running without Administrator privileges (ETW requires elevation).
    ElevationRequired,
    /// Metering has not been started (e.g., offline or unit test mode).
    Idle,
    /// ETW initialization failed with an unexpected Windows error.
    Error,
}

/// Category of an entry in the activity log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
    RuleChange,
    ModeChange,
    BudgetChange,
    Alert,
    System,
}

/// A single auditable event recorded by Gauge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub id: u64,
    /// Unix timestamp in milliseconds (formatted in the user's local timezone by the UI).
    pub timestamp_ms: u64,
    pub subject: String,
    pub detail: String,
    pub kind: ActivityKind,
}

/// Aggregated download/upload bytes for a single calendar date (`YYYY-MM-DD`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsagePoint {
    pub date: String,
    pub download_bytes: u64,
    pub upload_bytes: u64,
}

/// Interactive prompt raised when an executable without an explicit rule attempts
/// network activity while new-app prompting (or `BlockByDefault` mode) is active.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAppPrompt {
    pub app_id: String,
    pub name: String,
    pub exe_name: String,
    pub exe_path: String,
    pub first_seen_ms: u64,
    pub bytes_observed: u64,
}

/// Top-level snapshot displayed on the Gauge dashboard and sidebar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOverview {
    pub firewall_enabled: bool,
    pub firewall_mode: FirewallMode,
    pub prompt_new_apps: bool,
    /// Closing the window keeps Gauge running in the notification area.
    pub close_to_tray: bool,
    /// False until first-run setup is finished or skipped.
    pub onboarding_done: bool,
    pub engine_stage: EngineStage,
    pub firewall_note: String,
    pub active_wfp_filters: usize,
    pub metering_status: MeteringStatus,
    pub metering_note: String,
    pub db_path: Option<String>,
    pub total_apps: usize,
    pub running_apps: usize,
    pub blocked_apps: usize,
    pub allowed_apps: usize,
    pub custom_rules_count: usize,
    pub total_bytes_today: u64,
    pub total_bytes_month: u64,
    pub rate_down_bps: u64,
    pub rate_up_bps: u64,
    pub budget: DataBudgetConfig,
}

/// Live payload emitted every second from Rust to the UI over Tauri events (`gauge:tick`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficTick {
    pub overview: SystemOverview,
    pub apps: Vec<AppEntry>,
}
