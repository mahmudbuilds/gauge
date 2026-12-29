use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::NaiveDate;

use crate::backup::{BACKUP_FORMAT_VERSION, BackupAppRule, GaugeConfigBackup, ImportSummary};
use crate::model::{
    ActivityEntry, ActivityKind, AppEntry, DailyUsagePoint, DataBudgetConfig, EngineStage,
    FirewallMode, MeteringStatus, PendingAppPrompt, RuleAction, SystemOverview, TrafficTick,
};
use crate::presets::{
    BUILTIN_PRESETS, DataSaverPreset, PresetApplyResult, find_preset, matches_preset,
};
use crate::scanner::{ScannedApp, normalize_exe_id, prettify_app_name, scan_running_apps};
use crate::storage::{
    GaugeStore, PersistedSettings, format_date_key, format_month_prefix, local_today,
};
use crate::wfp::{
    AppFilterSpec, FilterVerdict, FirewallBackendStatus, FirewallPolicyPlan, WfpController,
};

const MAX_ACTIVITY_LOG: usize = 100;

/// Central state machine for Gauge.
///
/// Owns discovered executables, firewall rules, per-app and global budgets,
/// real-time traffic counters, and optional SQLite persistence (`GaugeStore`).
#[derive(Debug)]
pub struct GaugeEngine {
    firewall_enabled: bool,
    firewall_mode: FirewallMode,
    prompt_new_apps: bool,
    close_to_tray: bool,
    onboarding_done: bool,
    tray_hint_shown: bool,
    engine_stage: EngineStage,
    metering_status: MeteringStatus,
    metering_note: String,
    discovered_apps: HashMap<String, ScannedApp>,
    rules: HashMap<String, RuleAction>,
    caps_mb: HashMap<String, u64>,
    pending_prompts: HashMap<String, PendingAppPrompt>,
    newly_queued_prompts: Vec<PendingAppPrompt>,
    dismissed_prompts: HashSet<String>,
    today_usage: HashMap<String, (u64, u64)>,
    live_rates: HashMap<String, (u64, u64)>,
    system_fallback_rates: (u64, u64),
    current_date: NaiveDate,
    month_bytes_before_today: u64,
    daily_warn_fired: bool,
    cap_warned_apps: HashSet<String>,
    budget: DataBudgetConfig,
    activity: Vec<ActivityEntry>,
    newly_raised_alerts: Vec<ActivityEntry>,
    next_event_id: u64,
    store: Option<GaugeStore>,
    wfp: WfpController,
    self_exe_path: Option<String>,
}

impl Default for GaugeEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GaugeEngine {
    /// Creates an in-memory engine with safe defaults and performs an initial live OS scan.
    pub fn new() -> Self {
        let mut engine = Self::new_empty();
        engine.refresh_processes();
        engine.record_activity(
            "Gauge",
            "Started in memory — scanning live Windows processes",
            ActivityKind::System,
        );
        engine
    }

    /// Creates an engine backed by SQLite, restoring saved settings, rules, caps,
    /// and today's/month's data consumption, then scanning live Windows processes.
    pub fn new_with_store(store: GaugeStore) -> Self {
        let mut engine = Self::new_empty_with_store(store);
        let running = engine.refresh_processes();
        engine.record_activity(
            "Gauge",
            &format!("Loaded local database — {running} running executable(s) detected"),
            ActivityKind::System,
        );
        engine
    }

    /// Creates an empty in-memory engine without hitting the OS process table (for unit tests).
    pub fn new_empty() -> Self {
        Self {
            firewall_enabled: true,
            firewall_mode: FirewallMode::AllowByDefault,
            prompt_new_apps: false,
            close_to_tray: true,
            onboarding_done: false,
            tray_hint_shown: false,
            engine_stage: EngineStage::Preview,
            metering_status: MeteringStatus::Idle,
            metering_note: "Waiting for network meter".to_string(),
            discovered_apps: HashMap::new(),
            rules: HashMap::new(),
            caps_mb: HashMap::new(),
            pending_prompts: HashMap::new(),
            newly_queued_prompts: Vec::new(),
            dismissed_prompts: HashSet::new(),
            today_usage: HashMap::new(),
            live_rates: HashMap::new(),
            system_fallback_rates: (0, 0),
            current_date: local_today(),
            month_bytes_before_today: 0,
            daily_warn_fired: false,
            cap_warned_apps: HashSet::new(),
            budget: DataBudgetConfig::default(),
            activity: Vec::new(),
            newly_raised_alerts: Vec::new(),
            next_event_id: 1,
            store: None,
            wfp: WfpController::new_preview(),
            self_exe_path: None,
        }
    }

    /// Creates an engine backed by `store` without hitting the OS process table
    /// (ideal for deterministic persistence & traffic unit tests).
    pub fn new_empty_with_store(store: GaugeStore) -> Self {
        let today = local_today();
        let today_key = format_date_key(today);
        let month_prefix = format_month_prefix(today);

        let settings = store.load_settings().unwrap_or_default();
        let saved_apps = store.load_apps().unwrap_or_default();
        let today_usage = store.load_daily_usage(&today_key).unwrap_or_default();
        let month_total = store.load_month_total_bytes(&month_prefix).unwrap_or(0);
        let today_total: u64 = today_usage.values().map(|(d, u)| d + u).sum();

        let mut engine = Self::new_empty();
        engine.firewall_enabled = settings.firewall_enabled;
        engine.firewall_mode = settings.firewall_mode;
        engine.prompt_new_apps = settings.prompt_new_apps;
        engine.close_to_tray = settings.close_to_tray;
        engine.onboarding_done = settings.onboarding_done;
        engine.tray_hint_shown = settings.tray_hint_shown;
        engine.budget = settings.budget;
        engine.current_date = today;
        engine.today_usage = today_usage;
        engine.month_bytes_before_today = month_total.saturating_sub(today_total);

        for saved in saved_apps {
            if saved.rule != RuleAction::Inherit {
                engine.rules.insert(saved.app.id.clone(), saved.rule);
            }
            if let Some(cap) = saved.daily_cap_mb {
                engine.caps_mb.insert(saved.app.id.clone(), cap);
            }
            engine.discovered_apps.insert(saved.app.id.clone(), saved.app);
        }

        engine.store = Some(store);
        engine
    }

    /// Updates the status badge explaining whether live ETW metering is active.
    pub fn set_metering_status(&mut self, status: MeteringStatus, note: impl Into<String>) {
        let note_str = note.into();
        let changed = self.metering_status != status || self.metering_note != note_str;
        self.metering_status = status;
        self.metering_note = note_str.clone();
        if changed {
            self.record_activity("Network meter", &note_str, ActivityKind::System);
        }
    }

    /// Attaches a live (or non-elevated) Windows Filtering Platform controller and
    /// immediately reconciles any restored rules into the dynamic WFP sublayer.
    pub fn attach_wfp(&mut self, controller: WfpController) {
        let status = controller.status();
        let note = controller.note().to_string();
        self.wfp = controller;
        self.self_exe_path = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().to_string());
        self.engine_stage = if status == FirewallBackendStatus::ActiveWfp {
            EngineStage::ActiveWfp
        } else {
            EngineStage::Preview
        };

        self.sync_wfp();

        let detail = if status == FirewallBackendStatus::ActiveWfp {
            format!(
                "{note} ({} filter(s) installed)",
                self.wfp.active_filter_count()
            )
        } else {
            note
        };
        self.record_activity("WFP Firewall", &detail, ActivityKind::System);
    }

    /// Compiles the current engine state into a deterministic, OS-independent WFP policy plan.
    pub fn compile_firewall_plan(&self) -> FirewallPolicyPlan {
        if !self.firewall_enabled {
            return FirewallPolicyPlan::disabled();
        }

        let mut app_filters: Vec<AppFilterSpec> = Vec::new();
        for app in self.discovered_apps.values() {
            let rule = self
                .rules
                .get(&app.id)
                .copied()
                .unwrap_or(RuleAction::Inherit);
            let cap_auto_blocked = self.is_auto_blocked_by_cap(&app.id, rule);

            if cap_auto_blocked {
                app_filters.push(AppFilterSpec {
                    app_id: app.id.clone(),
                    exe_path: app.exe_path.clone(),
                    verdict: FilterVerdict::Block,
                    reason: "Auto-blocked: daily data cap reached".to_string(),
                });
                continue;
            }

            match (self.firewall_mode, rule) {
                (FirewallMode::AllowByDefault, RuleAction::Block) => {
                    app_filters.push(AppFilterSpec {
                        app_id: app.id.clone(),
                        exe_path: app.exe_path.clone(),
                        verdict: FilterVerdict::Block,
                        reason: "Blocked by user rule".to_string(),
                    });
                }
                (FirewallMode::BlockByDefault, RuleAction::Allow) => {
                    app_filters.push(AppFilterSpec {
                        app_id: app.id.clone(),
                        exe_path: app.exe_path.clone(),
                        verdict: FilterVerdict::Allow,
                        reason: "Allowed by user rule".to_string(),
                    });
                }
                (FirewallMode::BlockByDefault, RuleAction::Block) => {
                    app_filters.push(AppFilterSpec {
                        app_id: app.id.clone(),
                        exe_path: app.exe_path.clone(),
                        verdict: FilterVerdict::Block,
                        reason: "Explicitly blocked by user rule".to_string(),
                    });
                }
                _ => {}
            }
        }

        // Deterministic ordering makes tests and diagnostics clean.
        app_filters.sort_by(|a, b| a.app_id.cmp(&b.app_id));

        FirewallPolicyPlan {
            enabled: true,
            mode: self.firewall_mode,
            allow_loopback: true,
            self_exe_path: self.self_exe_path.clone(),
            app_filters,
        }
    }

    /// Reconciles the attached WFP controller to match the current engine state.
    pub fn sync_wfp(&mut self) {
        let plan = self.compile_firewall_plan();
        if let Err(err) = self.wfp.sync(&plan) {
            self.record_activity(
                "WFP Firewall",
                &format!("Failed to sync WFP filters: {err}"),
                ActivityKind::Alert,
            );
        }
    }

    /// Closes the dynamic WFP session cleanly on app exit.
    pub fn shutdown_wfp(&mut self) {
        let _ = self.wfp.clear_all();
        self.wfp.close();
    }

    /// Refreshes the list of currently running executables on this machine.
    /// Previously seen apps stay in the table with `process_count = 0` so saved rules
    /// and today's usage remain visible even after an app closes.
    pub fn refresh_processes(&mut self) -> usize {
        let live = scan_running_apps();
        self.merge_scanned_processes(live)
    }

    /// Merges an already-scanned process map into the engine without running `sysinfo`
    /// under `GaugeEngine`'s mutex (keeps background refreshes zero-lag for UI clicks).
    pub fn merge_scanned_processes(&mut self, live: HashMap<String, ScannedApp>) -> usize {
        let running_count = live.len();

        for app in self.discovered_apps.values_mut() {
            app.process_count = 0;
        }

        for (id, scanned) in live {
            self.discovered_apps.insert(id, scanned);
        }

        self.persist_running_apps();
        running_count
    }

    /// Inserts a synthetic app (primarily for deterministic unit testing).
    pub fn register_app_for_test(&mut self, app: ScannedApp) {
        self.discovered_apps.insert(app.id.clone(), app);
        self.persist_running_apps();
    }

    /// Applies one interval's per-app `(download_delta, upload_delta)` bytes, updates
    /// live throughput rates, persists deltas to SQLite, and checks data-budget alerts.
    pub fn apply_traffic_tick(
        &mut self,
        deltas: HashMap<String, (u64, u64)>,
        newly_seen_apps: HashMap<String, ScannedApp>,
        system_fallback_rates: Option<(u64, u64)>,
        elapsed_secs: f64,
    ) -> TrafficTick {
        self.apply_traffic_tick_at(
            local_today(),
            deltas,
            newly_seen_apps,
            system_fallback_rates,
            elapsed_secs,
        )
    }

    /// Deterministic version of `apply_traffic_tick` with an explicit date (for testing midnight rollover).
    pub fn apply_traffic_tick_at(
        &mut self,
        today: NaiveDate,
        deltas: HashMap<String, (u64, u64)>,
        newly_seen_apps: HashMap<String, ScannedApp>,
        system_fallback_rates: Option<(u64, u64)>,
        elapsed_secs: f64,
    ) -> TrafficTick {
        // Handle midnight calendar date rollover cleanly.
        let mut policy_changed = false;
        if today != self.current_date {
            self.rollover_day(today);
            policy_changed = true;
        }

        // Register any brand-new executables observed by ETW before applying their bytes.
        if !newly_seen_apps.is_empty() {
            let mut to_upsert = Vec::new();
            for (id, app) in newly_seen_apps {
                if !self.discovered_apps.contains_key(&id) {
                    to_upsert.push(app.clone());
                    self.discovered_apps.insert(id, app);
                }
            }
            if !to_upsert.is_empty() {
                if let Some(store) = self.store.as_mut() {
                    let _ = store.upsert_apps_batch(to_upsert.iter(), now_ms());
                }
            }
        }

        let secs = elapsed_secs.max(0.1);
        self.live_rates.clear();
        self.system_fallback_rates = system_fallback_rates.unwrap_or((0, 0));

        let mut db_batch: Vec<(String, u64, u64)> = Vec::new();
        let mut newly_exceeded_caps: Vec<(String, u64, u64)> = Vec::new();

        for (raw_id, (down_delta, up_delta)) in deltas {
            if down_delta == 0 && up_delta == 0 {
                continue;
            }
            let id = normalize_exe_id(&raw_id);
            let entry = self.today_usage.entry(id.clone()).or_insert((0, 0));
            entry.0 = entry.0.saturating_add(down_delta);
            entry.1 = entry.1.saturating_add(up_delta);

            let down_bps = (down_delta as f64 / secs).round() as u64;
            let up_bps = (up_delta as f64 / secs).round() as u64;
            self.live_rates.insert(id.clone(), (down_bps, up_bps));

            db_batch.push((id.clone(), down_delta, up_delta));

            // Queue an interactive "New app wants internet" prompt when prompting is enabled
            // (or in strict BlockByDefault mode) and this executable has no explicit rule yet.
            let should_prompt =
                self.prompt_new_apps || matches!(self.firewall_mode, FirewallMode::BlockByDefault);
            if should_prompt
                && !self.rules.contains_key(&id)
                && !self.dismissed_prompts.contains(&id)
            {
                let delta_total = down_delta.saturating_add(up_delta);
                if let Some(existing) = self.pending_prompts.get_mut(&id) {
                    existing.bytes_observed = existing.bytes_observed.saturating_add(delta_total);
                } else if let Some(app) = self.discovered_apps.get(&id) {
                    let prompt = PendingAppPrompt {
                        app_id: app.id.clone(),
                        name: app.name.clone(),
                        exe_name: app.exe_name.clone(),
                        exe_path: app.exe_path.clone(),
                        first_seen_ms: now_ms(),
                        bytes_observed: delta_total,
                    };
                    self.pending_prompts.insert(id.clone(), prompt.clone());
                    self.newly_queued_prompts.push(prompt);
                }
            }

            if let Some(&cap_mb) = self.caps_mb.get(&id) {
                let used_bytes = entry.0 + entry.1;
                let cap_bytes = cap_mb.saturating_mul(1024 * 1024);
                if used_bytes >= cap_bytes && !self.cap_warned_apps.contains(&id) {
                    self.cap_warned_apps.insert(id.clone());
                    newly_exceeded_caps.push((id, used_bytes, cap_mb));
                }
            }
        }

        if !db_batch.is_empty() {
            let date_key = format_date_key(self.current_date);
            if let Some(store) = self.store.as_mut() {
                let _ = store.add_usage_batch(&date_key, &db_batch);
            }
        }

        // Record per-app cap crossings (once per app per day).
        for (app_id, _used_bytes, cap_mb) in newly_exceeded_caps {
            let app_name = self
                .discovered_apps
                .get(&app_id)
                .map(|a| a.name.clone())
                .unwrap_or_else(|| app_id.clone());
            let detail = if self.budget.auto_block_on_cap {
                policy_changed = true;
                format!("Reached daily data cap ({cap_mb} MB) — auto-blocked until midnight")
            } else {
                format!("Reached daily data cap ({cap_mb} MB)")
            };
            self.record_activity(&app_name, &detail, ActivityKind::Alert);
        }

        if policy_changed {
            self.sync_wfp();
        }

        // Also drain any apps dropped by Gauge's Weight-1 `BlockByDefault` WFP catch-all
        // so blocked unlisted apps raise interactive prompts even at 0 bytes transferred.
        let wfp_dropped = self.wfp.drain_default_blocked_paths();
        if !wfp_dropped.is_empty() {
            self.record_wfp_blocked_paths(&wfp_dropped);
        }

        // Check global daily budget warning threshold (once per day).
        let today_total: u64 = self.today_usage.values().map(|(d, u)| d + u).sum();
        let daily_cap_bytes = (self.budget.daily_cap_gb * 1024.0 * 1024.0 * 1024.0) as u64;
        if daily_cap_bytes > 0 && !self.daily_warn_fired {
            let pct = ((today_total as f64 / daily_cap_bytes as f64) * 100.0) as u8;
            if pct >= self.budget.warn_at_percent {
                self.daily_warn_fired = true;
                self.record_activity(
                    "Data budget",
                    &format!(
                        "Reached {}% of your {:.1} GB daily data budget",
                        pct.min(100),
                        self.budget.daily_cap_gb
                    ),
                    ActivityKind::Alert,
                );
            }
        }

        self.snapshot()
    }

    fn rollover_day(&mut self, new_date: NaiveDate) {
        let same_month = format_month_prefix(new_date) == format_month_prefix(self.current_date);
        if same_month {
            let prev_today: u64 = self.today_usage.values().map(|(d, u)| d + u).sum();
            self.month_bytes_before_today =
                self.month_bytes_before_today.saturating_add(prev_today);
        } else {
            self.month_bytes_before_today = 0;
        }

        self.current_date = new_date;
        self.today_usage.clear();
        self.live_rates.clear();
        self.daily_warn_fired = false;
        self.cap_warned_apps.clear();

        if let Some(store) = self.store.as_ref() {
            let date_key = format_date_key(new_date);
            let month_prefix = format_month_prefix(new_date);
            self.today_usage = store.load_daily_usage(&date_key).unwrap_or_default();
            let month_total = store.load_month_total_bytes(&month_prefix).unwrap_or(0);
            let today_total: u64 = self.today_usage.values().map(|(d, u)| d + u).sum();
            self.month_bytes_before_today = month_total.saturating_sub(today_total);
        }
    }

    /// Returns a combined `{ overview, apps }` snapshot (used for live `"gauge:tick"` events).
    pub fn snapshot(&self) -> TrafficTick {
        let apps = self.list_apps();
        let overview = self.overview_from_apps(&apps);
        TrafficTick { overview, apps }
    }

    /// Returns daily usage totals for the last `days` calendar days (oldest -> newest).
    pub fn daily_history(&self, days: u32) -> Vec<DailyUsagePoint> {
        if let Some(store) = self.store.as_ref() {
            if let Ok(series) = store.load_daily_history(self.current_date, days) {
                return series;
            }
        }
        let (down, up) = self
            .today_usage
            .values()
            .fold((0u64, 0u64), |(ad, au), (d, u)| (ad + d, au + u));
        vec![DailyUsagePoint {
            date: format_date_key(self.current_date),
            download_bytes: down,
            upload_bytes: up,
        }]
    }

    /// Computes whether an app is effectively allowed right now (ignoring per-app cap state).
    pub fn is_effective_allowed(&self, rule: RuleAction) -> bool {
        if !self.firewall_enabled {
            return true;
        }
        match rule {
            RuleAction::Allow => true,
            RuleAction::Block => false,
            RuleAction::Inherit => matches!(self.firewall_mode, FirewallMode::AllowByDefault),
        }
    }

    fn is_cap_exceeded(&self, app_id: &str) -> bool {
        let Some(&cap_mb) = self.caps_mb.get(app_id) else {
            return false;
        };
        let (down, up) = self.today_usage.get(app_id).copied().unwrap_or((0, 0));
        down.saturating_add(up) >= cap_mb.saturating_mul(1024 * 1024)
    }

    fn is_auto_blocked_by_cap(&self, app_id: &str, rule: RuleAction) -> bool {
        self.firewall_enabled
            && self.budget.auto_block_on_cap
            && rule != RuleAction::Allow
            && self.is_cap_exceeded(app_id)
    }

    fn is_app_effective_allowed(&self, app_id: &str, rule: RuleAction) -> bool {
        if self.is_auto_blocked_by_cap(app_id, rule) {
            return false;
        }
        self.is_effective_allowed(rule)
    }

    /// Returns all known apps sorted cleanly: custom rules first, then highest traffic today,
    /// then running apps alphabetically.
    pub fn list_apps(&self) -> Vec<AppEntry> {
        let mut items: Vec<AppEntry> = self
            .discovered_apps
            .values()
            .map(|app| self.build_app_entry(app))
            .collect();

        items.sort_by(|a, b| {
            let a_custom = a.rule != RuleAction::Inherit;
            let b_custom = b.rule != RuleAction::Inherit;
            let a_today = a.download_bytes_today + a.upload_bytes_today;
            let b_today = b.download_bytes_today + b.upload_bytes_today;
            b_custom
                .cmp(&a_custom)
                .then_with(|| b_today.cmp(&a_today))
                .then_with(|| b.is_running.cmp(&a.is_running))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        items
    }

    /// Returns high-level dashboard metrics.
    pub fn overview(&self) -> SystemOverview {
        let apps = self.list_apps();
        self.overview_from_apps(&apps)
    }

    fn overview_from_apps(&self, apps: &[AppEntry]) -> SystemOverview {
        let running_apps = apps.iter().filter(|a| a.is_running).count();
        let blocked_apps = apps.iter().filter(|a| !a.effective_allowed).count();
        let allowed_apps = apps.len().saturating_sub(blocked_apps);
        let custom_rules_count = self
            .rules
            .values()
            .filter(|r| **r != RuleAction::Inherit)
            .count();
        let total_bytes_today: u64 = self.today_usage.values().map(|(d, u)| d + u).sum();
        let total_bytes_month = self
            .month_bytes_before_today
            .saturating_add(total_bytes_today);

        let (etw_down, etw_up) = self
            .live_rates
            .values()
            .fold((0u64, 0u64), |(ad, au), (d, u)| (ad + d, au + u));

        let (rate_down_bps, rate_up_bps) =
            if self.metering_status == MeteringStatus::ActiveEtw && (etw_down > 0 || etw_up > 0) {
                (etw_down, etw_up)
            } else {
                self.system_fallback_rates
            };

        SystemOverview {
            firewall_enabled: self.firewall_enabled,
            firewall_mode: self.firewall_mode,
            prompt_new_apps: self.prompt_new_apps,
            close_to_tray: self.close_to_tray,
            onboarding_done: self.onboarding_done,
            engine_stage: self.engine_stage,
            firewall_note: self.wfp.note().to_string(),
            active_wfp_filters: self.wfp.active_filter_count(),
            metering_status: self.metering_status,
            metering_note: self.metering_note.clone(),
            db_path: self
                .store
                .as_ref()
                .and_then(|s| s.path().map(|p| p.to_string_lossy().to_string())),
            total_apps: apps.len(),
            running_apps,
            blocked_apps,
            allowed_apps,
            custom_rules_count,
            total_bytes_today,
            total_bytes_month,
            rate_down_bps,
            rate_up_bps,
            budget: self.budget.clone(),
        }
    }

    /// Sets an explicit rule (`Allow`, `Block`, or `Inherit`) for an app by its ID/path.
    pub fn set_app_rule(&mut self, id_or_path: &str, action: RuleAction) -> Result<AppEntry, String> {
        let key = normalize_exe_id(id_or_path);
        let app_clone = self
            .discovered_apps
            .get(&key)
            .cloned()
            .ok_or_else(|| format!("Application not found: {id_or_path}"))?;

        if action == RuleAction::Inherit {
            self.rules.remove(&key);
        } else {
            self.rules.insert(key.clone(), action);
            self.pending_prompts.remove(&key);
        }

        if let Some(store) = self.store.as_ref() {
            let _ = store.save_rule(&app_clone, action, now_ms());
        }
        self.sync_wfp();

        let verb = match action {
            RuleAction::Allow => "Rule set to Allow",
            RuleAction::Block => "Rule set to Block",
            RuleAction::Inherit => "Rule reset to Inherit global mode",
        };
        self.record_activity(&app_clone.name, verb, ActivityKind::RuleChange);

        Ok(self.build_app_entry(&app_clone))
    }

    /// Sets or clears a per-app daily data cap (in MB).
    pub fn set_app_daily_cap(
        &mut self,
        id_or_path: &str,
        daily_cap_mb: Option<u64>,
    ) -> Result<AppEntry, String> {
        let key = normalize_exe_id(id_or_path);
        let app_clone = self
            .discovered_apps
            .get(&key)
            .cloned()
            .ok_or_else(|| format!("Application not found: {id_or_path}"))?;

        let clean_cap = daily_cap_mb.filter(|&mb| mb > 0);
        match clean_cap {
            Some(mb) => {
                self.caps_mb.insert(key.clone(), mb);
                self.cap_warned_apps.remove(&key);
                self.record_activity(
                    &app_clone.name,
                    &format!("Daily data cap set to {mb} MB"),
                    ActivityKind::BudgetChange,
                );
            }
            None => {
                self.caps_mb.remove(&key);
                self.cap_warned_apps.remove(&key);
                self.record_activity(
                    &app_clone.name,
                    "Daily data cap removed",
                    ActivityKind::BudgetChange,
                );
            }
        }

        if let Some(store) = self.store.as_ref() {
            let _ = store.save_daily_cap(&app_clone, clean_cap, now_ms());
        }
        self.sync_wfp();

        Ok(self.build_app_entry(&app_clone))
    }

    /// Toggles the master firewall switch on or off.
    pub fn set_firewall_enabled(&mut self, enabled: bool) -> SystemOverview {
        self.firewall_enabled = enabled;
        self.persist_settings();
        self.sync_wfp();
        let detail = if enabled {
            "Firewall protection enabled"
        } else {
            "Firewall paused — all apps currently allowed"
        };
        self.record_activity("Firewall", detail, ActivityKind::ModeChange);
        self.overview()
    }

    /// Switches between `AllowByDefault` (Blocklist) and `BlockByDefault` (Allowlist).
    pub fn set_firewall_mode(&mut self, mode: FirewallMode) -> SystemOverview {
        self.firewall_mode = mode;
        self.persist_settings();
        self.sync_wfp();
        let detail = match mode {
            FirewallMode::AllowByDefault => "Mode switched to Allow by default (Blocklist)",
            FirewallMode::BlockByDefault => "Mode switched to Block by default (Allowlist)",
        };
        self.record_activity("Firewall", detail, ActivityKind::ModeChange);
        self.overview()
    }

    /// Enables or disables interactive "New app wants internet" prompts.
    pub fn set_prompt_new_apps(&mut self, enabled: bool) -> SystemOverview {
        self.prompt_new_apps = enabled;
        self.persist_settings();
        let detail = if enabled {
            "Interactive new-app internet prompts enabled"
        } else {
            "Interactive new-app internet prompts disabled"
        };
        self.record_activity("Prompts", detail, ActivityKind::ModeChange);
        self.overview()
    }

    /// Whether closing the window should hide Gauge instead of quitting it.
    pub fn close_to_tray(&self) -> bool {
        self.close_to_tray
    }

    pub fn set_close_to_tray(&mut self, enabled: bool) -> SystemOverview {
        self.close_to_tray = enabled;
        self.persist_settings();
        self.overview()
    }

    /// Marks first-run setup as finished (`true`) or due to be shown again (`false`).
    pub fn set_onboarding_done(&mut self, done: bool) -> SystemOverview {
        self.onboarding_done = done;
        self.persist_settings();
        self.overview()
    }

    /// True exactly once per install: the first time Gauge hides in the notification area.
    pub fn claim_tray_hint(&mut self) -> bool {
        if self.tray_hint_shown {
            return false;
        }
        self.tray_hint_shown = true;
        self.persist_settings();
        true
    }

    /// Drains alerts raised since the last call (used by Tauri for Windows notifications).
    pub fn take_new_alerts(&mut self) -> Vec<ActivityEntry> {
        std::mem::take(&mut self.newly_raised_alerts)
    }

    /// Returns all unresolved "New app wants internet" prompts, newest first.
    pub fn list_pending_prompts(&self) -> Vec<PendingAppPrompt> {
        let mut prompts: Vec<PendingAppPrompt> = self.pending_prompts.values().cloned().collect();
        prompts.sort_by(|a, b| b.first_seen_ms.cmp(&a.first_seen_ms));
        prompts
    }

    /// Drains newly queued prompts created since the last call (used by Tauri to emit `gauge:new-app`).
    pub fn take_new_prompts(&mut self) -> Vec<PendingAppPrompt> {
        std::mem::take(&mut self.newly_queued_prompts)
    }

    /// Queues interactive "New app wants internet" prompts for executables blocked by
    /// Gauge's Weight-1 `BlockByDefault` WFP filter (zero bytes sent, caught via
    /// `FwpmNetEventSubscribe1`).
    pub fn record_wfp_blocked_paths(&mut self, exe_paths: &[String]) {
        if !self.firewall_enabled || !matches!(self.firewall_mode, FirewallMode::BlockByDefault) {
            return;
        }

        let mut newly_discovered = Vec::new();
        for raw_path in exe_paths {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                continue;
            }
            let id = normalize_exe_id(trimmed);
            if self.rules.contains_key(&id)
                || self.dismissed_prompts.contains(&id)
                || self.pending_prompts.contains_key(&id)
            {
                continue;
            }

            let app = if let Some(existing) = self.discovered_apps.get(&id) {
                existing.clone()
            } else {
                let exe_name = std::path::Path::new(trimmed)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "unknown.exe".to_string());
                let created = ScannedApp {
                    id: id.clone(),
                    name: prettify_app_name(&exe_name),
                    exe_name,
                    exe_path: trimmed.to_string(),
                    process_count: 1,
                };
                self.discovered_apps.insert(id.clone(), created.clone());
                newly_discovered.push(created.clone());
                created
            };

            let prompt = PendingAppPrompt {
                app_id: app.id.clone(),
                name: app.name.clone(),
                exe_name: app.exe_name.clone(),
                exe_path: app.exe_path.clone(),
                first_seen_ms: now_ms(),
                bytes_observed: 0,
            };
            self.pending_prompts.insert(id, prompt.clone());
            self.newly_queued_prompts.push(prompt);
        }

        if !newly_discovered.is_empty() {
            if let Some(store) = self.store.as_mut() {
                let _ = store.upsert_apps_batch(newly_discovered.iter(), now_ms());
            }
        }
    }

    /// Resolves a pending new-app prompt by applying `Allow`, `Block`, or dismissing (`Inherit`).
    pub fn resolve_app_prompt(
        &mut self,
        app_id: &str,
        action: RuleAction,
    ) -> Result<AppEntry, String> {
        let key = normalize_exe_id(app_id);
        self.pending_prompts.remove(&key);
        if action == RuleAction::Inherit {
            self.dismissed_prompts.insert(key.clone());
            let app = self
                .discovered_apps
                .get(&key)
                .ok_or_else(|| format!("Application not found: {app_id}"))?;
            return Ok(self.build_app_entry(app));
        }
        self.set_app_rule(&key, action)
    }

    /// Updates global PC data consumption budgets.
    pub fn update_budget(&mut self, mut config: DataBudgetConfig) -> SystemOverview {
        config.monthly_cap_gb = config.monthly_cap_gb.max(1.0);
        config.daily_cap_gb = config.daily_cap_gb.max(0.1);
        config.warn_at_percent = config.warn_at_percent.clamp(10, 100);

        let detail = format!(
            "Budget updated: {:.1} GB/day, {:.0} GB/month (warn at {}%)",
            config.daily_cap_gb, config.monthly_cap_gb, config.warn_at_percent
        );
        self.budget = config;
        self.daily_warn_fired = false;
        self.persist_settings();
        self.sync_wfp();
        self.record_activity("Data budget", &detail, ActivityKind::BudgetChange);
        self.overview()
    }

    /// Emergency safety hatch: clears all custom rules, restores `AllowByDefault`,
    /// removes every active WFP filter, and pauses filtering so you can never be locked out.
    pub fn panic_reset(&mut self) -> SystemOverview {
        let cleared = self.rules.len();
        self.rules.clear();
        self.firewall_mode = FirewallMode::AllowByDefault;
        self.firewall_enabled = false;
        if let Some(store) = self.store.as_ref() {
            let _ = store.clear_all_rules();
        }
        self.persist_settings();
        let _ = self.wfp.clear_all();
        self.record_activity(
            "Emergency reset",
            &format!("Cleared {cleared} custom rule(s) and restored open network access"),
            ActivityKind::System,
        );
        self.overview()
    }

    /// Exports all custom rules, per-app daily caps, firewall mode, and global budget
    /// as a pretty-printed portable JSON string.
    pub fn export_config_json(&self) -> Result<String, String> {
        let mut apps: Vec<BackupAppRule> = self
            .discovered_apps
            .values()
            .filter_map(|app| {
                let rule = self
                    .rules
                    .get(&app.id)
                    .copied()
                    .unwrap_or(RuleAction::Inherit);
                let daily_cap_mb = self.caps_mb.get(&app.id).copied();
                if rule == RuleAction::Inherit && daily_cap_mb.is_none() {
                    return None;
                }
                Some(BackupAppRule {
                    id: app.id.clone(),
                    name: app.name.clone(),
                    exe_name: app.exe_name.clone(),
                    exe_path: app.exe_path.clone(),
                    rule,
                    daily_cap_mb,
                })
            })
            .collect();
        apps.sort_by(|a, b| a.id.cmp(&b.id));

        let backup = GaugeConfigBackup {
            version: BACKUP_FORMAT_VERSION,
            exported_at_ms: now_ms(),
            firewall_mode: self.firewall_mode,
            budget: self.budget.clone(),
            apps,
        };
        backup.to_pretty_json()
    }

    /// Imports a portable Gauge JSON backup, merging rules and per-app caps, updating
    /// firewall mode & budget, persisting to SQLite, and syncing WFP atomically.
    pub fn import_config_json(&mut self, json: &str) -> Result<ImportSummary, String> {
        let backup = GaugeConfigBackup::from_json(json)?;

        self.firewall_mode = backup.firewall_mode;
        let mut budget = backup.budget;
        budget.monthly_cap_gb = budget.monthly_cap_gb.max(1.0);
        budget.daily_cap_gb = budget.daily_cap_gb.max(0.1);
        budget.warn_at_percent = budget.warn_at_percent.clamp(10, 100);
        self.budget = budget;
        self.daily_warn_fired = false;

        let ts = now_ms();
        let mut imported_rules = 0usize;
        let mut imported_caps = 0usize;

        for item in backup.apps {
            let key = normalize_exe_id(if item.exe_path.trim().is_empty() {
                &item.id
            } else {
                &item.exe_path
            });
            if key.is_empty() {
                continue;
            }

            let app_entry = self
                .discovered_apps
                .entry(key.clone())
                .or_insert_with(|| ScannedApp {
                    id: key.clone(),
                    name: if item.name.trim().is_empty() {
                        item.exe_name.clone()
                    } else {
                        item.name.clone()
                    },
                    exe_name: item.exe_name.clone(),
                    exe_path: item.exe_path.clone(),
                    process_count: 0,
                })
                .clone();

            if item.rule != RuleAction::Inherit {
                self.rules.insert(key.clone(), item.rule);
                imported_rules += 1;
                if let Some(store) = self.store.as_ref() {
                    let _ = store.save_rule(&app_entry, item.rule, ts);
                }
            }

            if let Some(mb) = item.daily_cap_mb.filter(|&v| v > 0) {
                self.caps_mb.insert(key.clone(), mb);
                self.cap_warned_apps.remove(&key);
                imported_caps += 1;
                if let Some(store) = self.store.as_ref() {
                    let _ = store.save_daily_cap(&app_entry, Some(mb), ts);
                }
            }
        }

        self.persist_settings();
        self.sync_wfp();
        self.record_activity(
            "Configuration import",
            &format!("Imported {imported_rules} rule(s) and {imported_caps} daily cap(s)"),
            ActivityKind::System,
        );

        Ok(ImportSummary {
            imported_rules,
            imported_caps,
            budget_updated: true,
        })
    }

    /// Returns `(app_id, exe_path)` pairs for the requested IDs (or all known apps when empty).
    pub fn resolve_exe_paths(&self, ids: &[String]) -> Vec<(String, String)> {
        if ids.is_empty() {
            return self
                .discovered_apps
                .values()
                .map(|a| (a.id.clone(), a.exe_path.clone()))
                .collect();
        }
        ids.iter()
            .filter_map(|raw| {
                let key = normalize_exe_id(raw);
                self.discovered_apps
                    .get(&key)
                    .map(|a| (a.id.clone(), a.exe_path.clone()))
            })
            .collect()
    }

    /// Returns recent activity entries, newest first.
    pub fn recent_activity(&self) -> Vec<ActivityEntry> {
        self.activity.iter().rev().cloned().collect()
    }

    /// Evaluates all built-in Data Saver presets against discovered executables on this PC.
    pub fn list_presets(&self) -> Vec<DataSaverPreset> {
        BUILTIN_PRESETS
            .iter()
            .map(|preset| {
                let mut matched_apps = 0usize;
                let mut blocked_apps = 0usize;
                for app in self.discovered_apps.values() {
                    if matches_preset(app, preset) {
                        matched_apps += 1;
                        let rule = self
                            .rules
                            .get(&app.id)
                            .copied()
                            .unwrap_or(RuleAction::Inherit);
                        if !self.is_app_effective_allowed(&app.id, rule) {
                            blocked_apps += 1;
                        }
                    }
                }
                DataSaverPreset {
                    id: preset.id.to_string(),
                    name: preset.name.to_string(),
                    description: preset.description.to_string(),
                    exe_patterns: preset.exe_names.iter().map(|s| (*s).to_string()).collect(),
                    matched_apps,
                    blocked_apps,
                }
            })
            .collect()
    }

    /// Applies (`block = true`) or reverts (`block = false`) a built-in Data Saver preset
    /// across all matching discovered apps, persisting rules and syncing WFP atomically.
    pub fn apply_preset(&mut self, preset_id: &str, block: bool) -> Result<PresetApplyResult, String> {
        let preset =
            find_preset(preset_id).ok_or_else(|| format!("Unknown Data Saver preset: {preset_id}"))?;

        let matching: Vec<ScannedApp> = self
            .discovered_apps
            .values()
            .filter(|app| matches_preset(app, preset))
            .cloned()
            .collect();

        let target_action = if block {
            RuleAction::Block
        } else {
            RuleAction::Inherit
        };

        let ts = now_ms();
        let mut affected_apps: Vec<String> = Vec::new();
        for app in &matching {
            if block {
                self.rules.insert(app.id.clone(), RuleAction::Block);
            } else {
                self.rules.remove(&app.id);
            }
            if let Some(store) = self.store.as_ref() {
                let _ = store.save_rule(app, target_action, ts);
            }
            affected_apps.push(app.name.clone());
        }
        affected_apps.sort();

        if !matching.is_empty() {
            self.sync_wfp();
        }

        let verb = if block { "Applied" } else { "Reverted" };
        self.record_activity(
            preset.name,
            &format!("{verb} Data Saver preset ({} app(s) updated)", affected_apps.len()),
            ActivityKind::RuleChange,
        );

        Ok(PresetApplyResult {
            preset_id: preset.id.to_string(),
            blocked: block,
            affected_count: affected_apps.len(),
            affected_apps,
        })
    }

    fn persist_settings(&mut self) {
        let snapshot = PersistedSettings {
            firewall_enabled: self.firewall_enabled,
            firewall_mode: self.firewall_mode,
            prompt_new_apps: self.prompt_new_apps,
            close_to_tray: self.close_to_tray,
            onboarding_done: self.onboarding_done,
            tray_hint_shown: self.tray_hint_shown,
            budget: self.budget.clone(),
        };
        if let Some(store) = self.store.as_mut() {
            let _ = store.save_settings(&snapshot);
        }
    }

    fn persist_running_apps(&mut self) {
        if let Some(store) = self.store.as_mut() {
            let apps: Vec<&ScannedApp> = self.discovered_apps.values().collect();
            let _ = store.upsert_apps_batch(apps, now_ms());
        }
    }

    fn build_app_entry(&self, app: &ScannedApp) -> AppEntry {
        let rule = self
            .rules
            .get(&app.id)
            .copied()
            .unwrap_or(RuleAction::Inherit);
        let effective_allowed = self.is_app_effective_allowed(&app.id, rule);
        let daily_cap_mb = self.caps_mb.get(&app.id).copied();
        let cap_exceeded = self.is_cap_exceeded(&app.id);
        let (download_bytes_today, upload_bytes_today) =
            self.today_usage.get(&app.id).copied().unwrap_or((0, 0));
        let (rate_down_bps, rate_up_bps) = self.live_rates.get(&app.id).copied().unwrap_or((0, 0));

        AppEntry {
            id: app.id.clone(),
            name: app.name.clone(),
            exe_name: app.exe_name.clone(),
            exe_path: app.exe_path.clone(),
            process_count: app.process_count,
            is_running: app.process_count > 0,
            rule,
            effective_allowed,
            download_bytes_today,
            upload_bytes_today,
            rate_down_bps,
            rate_up_bps,
            daily_cap_mb,
            cap_exceeded,
        }
    }

    fn record_activity(&mut self, subject: &str, detail: &str, kind: ActivityKind) {
        let entry = ActivityEntry {
            id: self.next_event_id,
            timestamp_ms: now_ms(),
            subject: subject.to_string(),
            detail: detail.to_string(),
            kind,
        };
        self.next_event_id += 1;
        if kind == ActivityKind::Alert {
            self.newly_raised_alerts.push(entry.clone());
        }
        self.activity.push(entry);

        if self.activity.len() > MAX_ACTIVITY_LOG {
            let overflow = self.activity.len() - MAX_ACTIVITY_LOG;
            self.activity.drain(0..overflow);
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_app(name: &str, path: &str) -> ScannedApp {
        ScannedApp {
            id: normalize_exe_id(path),
            name: name.to_string(),
            exe_name: format!("{}.exe", name.to_lowercase()),
            exe_path: path.to_string(),
            process_count: 2,
        }
    }

    #[test]
    fn tray_and_onboarding_choices_survive_a_restart() {
        let path = std::env::temp_dir().join(format!("gauge-shell-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let mut engine = GaugeEngine::new_empty_with_store(GaugeStore::open(&path).unwrap());
            assert!(engine.overview().close_to_tray);
            assert!(!engine.overview().onboarding_done);
            assert!(engine.claim_tray_hint());
            assert!(!engine.claim_tray_hint());
            engine.set_close_to_tray(false);
            engine.set_onboarding_done(true);
        }
        {
            let mut engine = GaugeEngine::new_empty_with_store(GaugeStore::open(&path).unwrap());
            assert!(!engine.close_to_tray());
            assert!(engine.overview().onboarding_done);
            assert!(!engine.claim_tray_hint());
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[test]
    fn crossing_a_limit_raises_one_alert_to_notify() {
        let mut engine = GaugeEngine::new_empty();
        let chrome = sample_app("Chrome", r"C:\Apps\chrome.exe");
        engine.register_app_for_test(chrome.clone());
        engine.set_app_daily_cap(&chrome.id, Some(1)).unwrap();
        assert!(engine.take_new_alerts().is_empty());

        for _ in 0..2 {
            let deltas = HashMap::from([(chrome.id.clone(), (2 * 1024 * 1024, 0))]);
            engine.apply_traffic_tick(deltas, HashMap::new(), None, 1.0);
        }
        let alerts = engine.take_new_alerts();
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].subject, "Chrome");
        assert!(engine.take_new_alerts().is_empty());
    }

    #[test]
    fn allow_by_default_allows_inherited_and_blocks_explicit() {
        let mut engine = GaugeEngine::new_empty();
        engine.register_app_for_test(sample_app("Chrome", r"C:\Apps\chrome.exe"));
        engine.register_app_for_test(sample_app("Updater", r"C:\Apps\updater.exe"));

        let updated = engine
            .set_app_rule(r"C:\Apps\updater.exe", RuleAction::Block)
            .expect("rule should apply");
        assert!(!updated.effective_allowed);

        let overview = engine.overview();
        assert_eq!(overview.total_apps, 2);
        assert_eq!(overview.blocked_apps, 1);
        assert_eq!(overview.allowed_apps, 1);
    }

    #[test]
    fn block_by_default_blocks_unlisted_apps_until_allowed() {
        let mut engine = GaugeEngine::new_empty();
        engine.register_app_for_test(sample_app("Firefox", r"C:\Apps\firefox.exe"));
        engine.set_firewall_mode(FirewallMode::BlockByDefault);

        assert_eq!(engine.overview().blocked_apps, 1);

        let allowed = engine
            .set_app_rule(r"C:\Apps\firefox.exe", RuleAction::Allow)
            .expect("allow rule should apply");
        assert!(allowed.effective_allowed);
        assert_eq!(engine.overview().blocked_apps, 0);
    }

    #[test]
    fn panic_reset_clears_rules_and_unblocks_everything() {
        let mut engine = GaugeEngine::new_empty();
        engine.register_app_for_test(sample_app("Spotify", r"C:\Apps\spotify.exe"));
        engine.set_firewall_mode(FirewallMode::BlockByDefault);
        engine
            .set_app_rule(r"C:\Apps\spotify.exe", RuleAction::Block)
            .unwrap();

        let overview = engine.panic_reset();
        assert!(!overview.firewall_enabled);
        assert_eq!(overview.firewall_mode, FirewallMode::AllowByDefault);
        assert_eq!(overview.blocked_apps, 0);
        assert_eq!(overview.custom_rules_count, 0);
    }

    #[test]
    fn per_app_daily_cap_can_be_set_and_cleared() {
        let mut engine = GaugeEngine::new_empty();
        engine.register_app_for_test(sample_app("Steam", r"C:\Apps\steam.exe"));

        let capped = engine
            .set_app_daily_cap(r"C:\Apps\steam.exe", Some(500))
            .unwrap();
        assert_eq!(capped.daily_cap_mb, Some(500));

        let uncapped = engine.set_app_daily_cap(r"C:\Apps\steam.exe", None).unwrap();
        assert_eq!(uncapped.daily_cap_mb, None);
    }

    #[test]
    fn traffic_ticks_accumulate_rates_totals_and_rollover_at_midnight() {
        let store = GaugeStore::open_in_memory().expect("in-memory sqlite");
        let mut engine = GaugeEngine::new_empty_with_store(store);
        engine.set_metering_status(MeteringStatus::ActiveEtw, "Live ETW active");
        let chrome = sample_app("Chrome", r"C:\Apps\chrome.exe");
        engine.register_app_for_test(chrome.clone());
        engine.set_app_daily_cap(&chrome.id, Some(1)).unwrap();

        let day1 = NaiveDate::from_ymd_opt(2026, 12, 27).unwrap();
        let day2 = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();

        let mut deltas = HashMap::new();
        deltas.insert(chrome.id.clone(), (1_200_000, 200_000));
        let tick1 = engine.apply_traffic_tick_at(day1, deltas, HashMap::new(), None, 2.0);

        assert_eq!(tick1.overview.total_bytes_today, 1_400_000);
        assert_eq!(tick1.overview.total_bytes_month, 1_400_000);
        assert_eq!(tick1.overview.rate_down_bps, 600_000);
        assert_eq!(tick1.overview.rate_up_bps, 100_000);
        // Should have logged a per-app daily cap alert once (> 1 MB).
        assert!(
            engine
                .recent_activity()
                .iter()
                .any(|e| e.kind == ActivityKind::Alert && e.subject == "Chrome")
        );

        // Next day: today resets to 0, while month carries yesterday's 1.4 MB forward.
        let mut day2_deltas = HashMap::new();
        day2_deltas.insert(chrome.id.clone(), (500_000, 0));
        let tick2 = engine.apply_traffic_tick_at(day2, day2_deltas, HashMap::new(), None, 1.0);
        assert_eq!(tick2.overview.total_bytes_today, 500_000);
        assert_eq!(tick2.overview.total_bytes_month, 1_900_000);
    }

    #[test]
    fn sqlite_persists_rules_budgets_and_usage_across_engine_restarts() {
        let tmp_dir = std::env::temp_dir().join(format!("gauge_test_{}", now_ms()));
        let db_path = tmp_dir.join("gauge.db");

        {
            let store = GaugeStore::open(&db_path).expect("open db");
            let mut engine = GaugeEngine::new_empty_with_store(store);
            let app = sample_app("Steam", r"C:\Games\steam.exe");
            engine.register_app_for_test(app.clone());
            engine.set_app_rule(&app.id, RuleAction::Block).unwrap();
            engine.set_app_daily_cap(&app.id, Some(250)).unwrap();
            engine.set_firewall_mode(FirewallMode::BlockByDefault);

            let mut deltas = HashMap::new();
            deltas.insert(app.id, (2_048, 1_024));
            engine.apply_traffic_tick(deltas, HashMap::new(), None, 1.0);
        }

        // Re-open the same database file in a fresh GaugeEngine instance.
        let reopened = GaugeStore::open(&db_path).expect("reopen db");
        let engine2 = GaugeEngine::new_empty_with_store(reopened);
        let overview = engine2.overview();
        assert_eq!(overview.firewall_mode, FirewallMode::BlockByDefault);
        assert_eq!(overview.total_bytes_today, 3_072);
        assert_eq!(overview.custom_rules_count, 1);

        let apps = engine2.list_apps();
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].rule, RuleAction::Block);
        assert_eq!(apps[0].daily_cap_mb, Some(250));
        assert_eq!(apps[0].download_bytes_today, 2_048);
        assert_eq!(apps[0].upload_bytes_today, 1_024);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn auto_block_on_cap_compiles_block_filter_and_unblocks_at_midnight() {
        let mut engine = GaugeEngine::new_empty();
        let steam = sample_app("Steam", r"C:\Games\steam.exe");
        engine.register_app_for_test(steam.clone());
        engine.set_app_daily_cap(&steam.id, Some(1)).unwrap();
        engine.update_budget(DataBudgetConfig {
            auto_block_on_cap: true,
            ..DataBudgetConfig::default()
        });

        let day1 = NaiveDate::from_ymd_opt(2026, 12, 27).unwrap();
        let day2 = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();

        // Cross the 1 MB cap.
        let mut deltas = HashMap::new();
        deltas.insert(steam.id.clone(), (1_500_000, 0));
        let tick = engine.apply_traffic_tick_at(day1, deltas, HashMap::new(), None, 1.0);
        assert!(tick.apps[0].cap_exceeded);
        assert!(!tick.apps[0].effective_allowed);

        // Policy plan should emit a Block filter for Steam.
        let plan = engine.compile_firewall_plan();
        assert_eq!(plan.app_filters.len(), 1);
        assert_eq!(plan.app_filters[0].verdict, FilterVerdict::Block);

        // Explicit user Allow overrides the auto-block cleanly.
        let allowed = engine.set_app_rule(&steam.id, RuleAction::Allow).unwrap();
        assert!(allowed.effective_allowed);
        assert!(engine.compile_firewall_plan().app_filters.is_empty());

        // Reset rule back to Inherit, then verify midnight rollover clears the cap block.
        engine.set_app_rule(&steam.id, RuleAction::Inherit).unwrap();
        assert!(!engine.list_apps()[0].effective_allowed);

        let next_day = engine.apply_traffic_tick_at(day2, HashMap::new(), HashMap::new(), None, 1.0);
        assert!(!next_day.apps[0].cap_exceeded);
        assert!(next_day.apps[0].effective_allowed);
        assert!(engine.compile_firewall_plan().app_filters.is_empty());
    }

    #[test]
    fn data_saver_preset_blocks_and_reverts_matching_apps() {
        let mut engine = GaugeEngine::new_empty();
        engine.register_app_for_test(sample_app("OneDrive", r"C:\Apps\OneDrive.exe"));
        engine.register_app_for_test(sample_app("Chrome", r"C:\Apps\chrome.exe"));

        let applied = engine.apply_preset("cloud-sync", true).expect("apply preset");
        assert_eq!(applied.affected_count, 1);
        assert_eq!(applied.affected_apps, vec!["OneDrive".to_string()]);
        assert_eq!(engine.overview().blocked_apps, 1);

        let presets = engine.list_presets();
        let cloud = presets.iter().find(|p| p.id == "cloud-sync").unwrap();
        assert_eq!(cloud.matched_apps, 1);
        assert_eq!(cloud.blocked_apps, 1);

        let reverted = engine.apply_preset("cloud-sync", false).expect("revert preset");
        assert_eq!(reverted.affected_count, 1);
        assert_eq!(engine.overview().blocked_apps, 0);
    }

    #[test]
    fn config_backup_round_trips_rules_caps_mode_and_budget() {
        let mut source = GaugeEngine::new_empty();
        let app = sample_app("Spotify", r"C:\Apps\spotify.exe");
        source.register_app_for_test(app.clone());
        source.set_app_rule(&app.id, RuleAction::Block).unwrap();
        source.set_app_daily_cap(&app.id, Some(300)).unwrap();
        source.set_firewall_mode(FirewallMode::BlockByDefault);
        source.update_budget(DataBudgetConfig {
            monthly_cap_gb: 200.0,
            daily_cap_gb: 6.5,
            warn_at_percent: 75,
            auto_block_on_cap: true,
        });

        let json = source.export_config_json().expect("export json");

        let mut target = GaugeEngine::new_empty();
        let summary = target.import_config_json(&json).expect("import json");
        assert_eq!(summary.imported_rules, 1);
        assert_eq!(summary.imported_caps, 1);
        assert!(summary.budget_updated);

        let overview = target.overview();
        assert_eq!(overview.firewall_mode, FirewallMode::BlockByDefault);
        assert_eq!(overview.budget.daily_cap_gb, 6.5);
        assert_eq!(overview.budget.monthly_cap_gb, 200.0);
        assert!(overview.budget.auto_block_on_cap);

        let apps = target.list_apps();
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].rule, RuleAction::Block);
        assert_eq!(apps[0].daily_cap_mb, Some(300));
    }

    #[test]
    fn new_app_prompts_queue_accumulate_and_resolve_cleanly() {
        let mut engine = GaugeEngine::new_empty();
        let app = sample_app("Updater", r"C:\Apps\updater.exe");
        engine.register_app_for_test(app.clone());
        engine.set_prompt_new_apps(true);

        let mut deltas = HashMap::new();
        deltas.insert(app.id.clone(), (4096, 512));
        engine.apply_traffic_tick(deltas, HashMap::new(), None, 1.0);

        let queued = engine.take_new_prompts();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].bytes_observed, 4608);
        assert_eq!(engine.list_pending_prompts().len(), 1);

        // Second traffic tick updates bytes_observed without duplicating the prompt.
        let mut deltas2 = HashMap::new();
        deltas2.insert(app.id.clone(), (1000, 0));
        engine.apply_traffic_tick(deltas2, HashMap::new(), None, 1.0);
        assert!(engine.take_new_prompts().is_empty());
        assert_eq!(engine.list_pending_prompts()[0].bytes_observed, 5608);

        // Resolving with Block removes the prompt and blocks the app.
        let resolved = engine
            .resolve_app_prompt(&app.id, RuleAction::Block)
            .expect("resolve prompt");
        assert!(!resolved.effective_allowed);
        assert!(engine.list_pending_prompts().is_empty());
    }

    #[test]
    fn wfp_drop_events_queue_new_app_prompt_in_block_by_default_mode() {
        let mut engine = GaugeEngine::new_empty();
        engine.set_firewall_mode(FirewallMode::BlockByDefault);

        // App was never seen by ETW or ProcessScanner yet — WFP blocked its very first packet.
        let curl_path = r"C:\Windows\System32\curl.exe".to_string();
        engine.record_wfp_blocked_paths(&[curl_path.clone()]);

        let prompts = engine.take_new_prompts();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].exe_name, "curl.exe");
        assert_eq!(prompts[0].bytes_observed, 0);

        // Duplicate drops do not create duplicate prompts.
        engine.record_wfp_blocked_paths(&[curl_path.clone()]);
        assert!(engine.take_new_prompts().is_empty());

        // User allows curl -> prompt clears and curl becomes effectively allowed.
        let allowed = engine
            .resolve_app_prompt(&prompts[0].app_id, RuleAction::Allow)
            .expect("allow dropped app");
        assert!(allowed.effective_allowed);
        assert!(engine.list_pending_prompts().is_empty());
    }
}
