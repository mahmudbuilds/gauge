use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::model::{
    ActivityEntry, ActivityKind, AppEntry, DataBudgetConfig, EngineStage, FirewallMode, RuleAction,
    SystemOverview,
};
use crate::scanner::{ScannedApp, normalize_exe_id, scan_running_apps};

const MAX_ACTIVITY_LOG: usize = 100;

/// Central state machine for Gauge.
///
/// In Phase 1, `GaugeEngine` lives in memory inside Tauri's managed `Mutex<GaugeEngine>`.
/// In Phase 2, we'll persist rules & byte counters into SQLite.
/// In Phase 3, rule changes here will also apply live Windows Filtering Platform (WFP) filters.
#[derive(Debug)]
pub struct GaugeEngine {
    firewall_enabled: bool,
    firewall_mode: FirewallMode,
    engine_stage: EngineStage,
    discovered_apps: HashMap<String, ScannedApp>,
    rules: HashMap<String, RuleAction>,
    caps_mb: HashMap<String, u64>,
    budget: DataBudgetConfig,
    activity: Vec<ActivityEntry>,
    next_event_id: u64,
}

impl Default for GaugeEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GaugeEngine {
    /// Creates a new engine with safe defaults (`AllowByDefault`) and performs an initial
    /// live scan of running Windows apps.
    pub fn new() -> Self {
        let mut engine = Self::new_empty();
        engine.refresh_processes();
        engine.record_activity(
            "Gauge",
            "Started in Preview mode — scanning live Windows processes",
            ActivityKind::System,
        );
        engine
    }

    /// Creates an empty engine without hitting the OS process table (handy for unit tests!).
    pub fn new_empty() -> Self {
        Self {
            firewall_enabled: true,
            firewall_mode: FirewallMode::AllowByDefault,
            engine_stage: EngineStage::Preview,
            discovered_apps: HashMap::new(),
            rules: HashMap::new(),
            caps_mb: HashMap::new(),
            budget: DataBudgetConfig::default(),
            activity: Vec::new(),
            next_event_id: 1,
        }
    }

    /// Refreshes the list of currently running executables on this machine.
    /// Apps that were previously seen stay in the table with `process_count = 0` so
    /// you don't lose visibility of apps you already configured rules for.
    pub fn refresh_processes(&mut self) -> usize {
        let live = scan_running_apps();
        let running_count = live.len();

        // Mark previously discovered apps as not currently running before merging.
        for app in self.discovered_apps.values_mut() {
            app.process_count = 0;
        }

        for (id, scanned) in live {
            self.discovered_apps.insert(id, scanned);
        }

        running_count
    }

    /// Inserts a synthetic app (primarily for deterministic unit testing).
    pub fn register_app_for_test(&mut self, app: ScannedApp) {
        self.discovered_apps.insert(app.id.clone(), app);
    }

    /// Computes whether an app is effectively allowed right now.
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

    /// Returns all known apps sorted cleanly: custom rules first, then running apps by name.
    pub fn list_apps(&self) -> Vec<AppEntry> {
        let mut items: Vec<AppEntry> = self
            .discovered_apps
            .values()
            .map(|app| self.build_app_entry(app))
            .collect();

        items.sort_by(|a, b| {
            let a_custom = a.rule != RuleAction::Inherit;
            let b_custom = b.rule != RuleAction::Inherit;
            b_custom
                .cmp(&a_custom)
                .then_with(|| b.is_running.cmp(&a.is_running))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        items
    }

    /// Returns high-level dashboard metrics.
    pub fn overview(&self) -> SystemOverview {
        let apps = self.list_apps();
        let running_apps = apps.iter().filter(|a| a.is_running).count();
        let blocked_apps = apps.iter().filter(|a| !a.effective_allowed).count();
        let allowed_apps = apps.len().saturating_sub(blocked_apps);
        let custom_rules_count = self
            .rules
            .values()
            .filter(|r| **r != RuleAction::Inherit)
            .count();
        let total_bytes_today = apps
            .iter()
            .map(|a| a.download_bytes_today + a.upload_bytes_today)
            .sum();

        SystemOverview {
            firewall_enabled: self.firewall_enabled,
            firewall_mode: self.firewall_mode,
            engine_stage: self.engine_stage,
            total_apps: apps.len(),
            running_apps,
            blocked_apps,
            allowed_apps,
            custom_rules_count,
            total_bytes_today,
            budget: self.budget.clone(),
        }
    }

    /// Sets an explicit rule (`Allow`, `Block`, or `Inherit`) for an app by its ID/path.
    pub fn set_app_rule(&mut self, id_or_path: &str, action: RuleAction) -> Result<AppEntry, String> {
        let key = normalize_exe_id(id_or_path);
        let app_name = self
            .discovered_apps
            .get(&key)
            .map(|a| a.name.clone())
            .ok_or_else(|| format!("Application not found: {id_or_path}"))?;

        if action == RuleAction::Inherit {
            self.rules.remove(&key);
        } else {
            self.rules.insert(key.clone(), action);
        }

        let verb = match action {
            RuleAction::Allow => "Rule set to Allow",
            RuleAction::Block => "Rule set to Block",
            RuleAction::Inherit => "Rule reset to Inherit global mode",
        };
        self.record_activity(&app_name, verb, ActivityKind::RuleChange);

        let app = self
            .discovered_apps
            .get(&key)
            .ok_or_else(|| "Application disappeared after update".to_string())?;
        Ok(self.build_app_entry(app))
    }

    /// Sets or clears a per-app daily data cap (in MB).
    pub fn set_app_daily_cap(
        &mut self,
        id_or_path: &str,
        daily_cap_mb: Option<u64>,
    ) -> Result<AppEntry, String> {
        let key = normalize_exe_id(id_or_path);
        let app_name = self
            .discovered_apps
            .get(&key)
            .map(|a| a.name.clone())
            .ok_or_else(|| format!("Application not found: {id_or_path}"))?;

        match daily_cap_mb {
            Some(mb) if mb > 0 => {
                self.caps_mb.insert(key.clone(), mb);
                self.record_activity(
                    &app_name,
                    &format!("Daily data cap set to {mb} MB"),
                    ActivityKind::BudgetChange,
                );
            }
            _ => {
                self.caps_mb.remove(&key);
                self.record_activity(&app_name, "Daily data cap removed", ActivityKind::BudgetChange);
            }
        }

        let app = self
            .discovered_apps
            .get(&key)
            .ok_or_else(|| "Application disappeared after update".to_string())?;
        Ok(self.build_app_entry(app))
    }

    /// Toggles the master firewall switch on or off.
    pub fn set_firewall_enabled(&mut self, enabled: bool) -> SystemOverview {
        self.firewall_enabled = enabled;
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
        let detail = match mode {
            FirewallMode::AllowByDefault => "Mode switched to Allow by default (Blocklist)",
            FirewallMode::BlockByDefault => "Mode switched to Block by default (Allowlist)",
        };
        self.record_activity("Firewall", detail, ActivityKind::ModeChange);
        self.overview()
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
        self.record_activity("Data budget", &detail, ActivityKind::BudgetChange);
        self.overview()
    }

    /// Emergency safety hatch: clears all custom rules, restores `AllowByDefault`,
    /// and pauses filtering so you can never be locked out of the network.
    pub fn panic_reset(&mut self) -> SystemOverview {
        let cleared = self.rules.len();
        self.rules.clear();
        self.firewall_mode = FirewallMode::AllowByDefault;
        self.firewall_enabled = false;
        self.record_activity(
            "Emergency reset",
            &format!("Cleared {cleared} custom rule(s) and restored open network access"),
            ActivityKind::System,
        );
        self.overview()
    }

    /// Returns recent activity entries, newest first.
    pub fn recent_activity(&self) -> Vec<ActivityEntry> {
        self.activity.iter().rev().cloned().collect()
    }

    fn build_app_entry(&self, app: &ScannedApp) -> AppEntry {
        let rule = self
            .rules
            .get(&app.id)
            .copied()
            .unwrap_or(RuleAction::Inherit);
        let effective_allowed = self.is_effective_allowed(rule);
        let daily_cap_mb = self.caps_mb.get(&app.id).copied();

        AppEntry {
            id: app.id.clone(),
            name: app.name.clone(),
            exe_name: app.exe_name.clone(),
            exe_path: app.exe_path.clone(),
            process_count: app.process_count,
            is_running: app.process_count > 0,
            rule,
            effective_allowed,
            download_bytes_today: 0,
            upload_bytes_today: 0,
            rate_down_bps: 0,
            rate_up_bps: 0,
            daily_cap_mb,
        }
    }

    fn record_activity(&mut self, subject: &str, detail: &str, kind: ActivityKind) {
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let entry = ActivityEntry {
            id: self.next_event_id,
            timestamp_ms,
            subject: subject.to_string(),
            detail: detail.to_string(),
            kind,
        };
        self.next_event_id += 1;
        self.activity.push(entry);

        if self.activity.len() > MAX_ACTIVITY_LOG {
            let overflow = self.activity.len() - MAX_ACTIVITY_LOG;
            self.activity.drain(0..overflow);
        }
    }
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
}
