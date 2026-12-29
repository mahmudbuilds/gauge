//! Local SQLite persistence for Gauge (`%LOCALAPPDATA%\Gauge\gauge.db`).
//!
//! Educational note — why SQLite (`rusqlite` with `bundled`)?
//! - Zero external server or DLLs: SQLite compiles directly into your Rust binary.
//! - ACID transactions: rules and byte counters won't corrupt if your PC loses power.
//! - Fast time-series queries: summing daily/monthly MB across apps is a single SQL `SUM`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::{Duration, Local, NaiveDate};
use rusqlite::{Connection, OptionalExtension, params};

use crate::model::{DailyUsagePoint, DataBudgetConfig, FirewallMode, RuleAction};
use crate::scanner::ScannedApp;

/// Persisted global settings loaded on startup.
#[derive(Debug, Clone, PartialEq)]
pub struct PersistedSettings {
    pub firewall_enabled: bool,
    pub firewall_mode: FirewallMode,
    pub prompt_new_apps: bool,
    /// Closing the window hides Gauge in the notification area instead of quitting.
    pub close_to_tray: bool,
    /// First-run setup has been finished or skipped.
    pub onboarding_done: bool,
    /// The one-time "Gauge is still running" notification has been shown.
    pub tray_hint_shown: bool,
    pub budget: DataBudgetConfig,
}

impl Default for PersistedSettings {
    fn default() -> Self {
        Self {
            firewall_enabled: true,
            firewall_mode: FirewallMode::AllowByDefault,
            prompt_new_apps: false,
            close_to_tray: true,
            onboarding_done: false,
            tray_hint_shown: false,
            budget: DataBudgetConfig::default(),
        }
    }
}

/// Persisted metadata + rule + cap for a known executable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedApp {
    pub app: ScannedApp,
    pub rule: RuleAction,
    pub daily_cap_mb: Option<u64>,
}

/// Thin, synchronous wrapper around a SQLite connection for Gauge.
#[derive(Debug)]
pub struct GaugeStore {
    conn: Connection,
    path: Option<PathBuf>,
}

impl GaugeStore {
    /// Opens (or creates) the SQLite database at `path` and ensures all tables exist.
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self, String> {
        let path_ref = path.as_ref();
        if let Some(parent) = path_ref.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create database directory: {e}"))?;
        }

        let conn = Connection::open(path_ref)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;

        let store = Self {
            conn,
            path: Some(path_ref.to_path_buf()),
        };
        store.init_schema()?;
        Ok(store)
    }

    /// Opens an ephemeral in-memory SQLite database (fast & isolated for unit tests).
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite database: {e}"))?;
        let store = Self { conn, path: None };
        store.init_schema()?;
        Ok(store)
    }

    /// Returns the database file path on disk (or `None` for in-memory stores).
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn init_schema(&self) -> Result<(), String> {
        // WAL mode allows fast concurrent writes without blocking reads.
        self.conn
            .execute_batch(
                "
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;

                CREATE TABLE IF NOT EXISTS settings (
                    key   TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS apps (
                    id           TEXT PRIMARY KEY,
                    name         TEXT NOT NULL,
                    exe_name     TEXT NOT NULL,
                    exe_path     TEXT NOT NULL,
                    rule         TEXT NOT NULL DEFAULT 'inherit',
                    daily_cap_mb INTEGER,
                    last_seen_ms INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS daily_usage (
                    date           TEXT NOT NULL,
                    app_id         TEXT NOT NULL,
                    download_bytes INTEGER NOT NULL DEFAULT 0,
                    upload_bytes   INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (date, app_id)
                );

                CREATE INDEX IF NOT EXISTS idx_daily_usage_date
                    ON daily_usage (date);
                ",
            )
            .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))
    }

    /// Loads global firewall & budget settings, falling back to safe defaults for missing keys.
    pub fn load_settings(&self) -> Result<PersistedSettings, String> {
        let mut settings = PersistedSettings::default();

        if let Some(v) = self.get_setting("firewall_enabled")? {
            settings.firewall_enabled = v != "false";
        }
        if let Some(v) = self.get_setting("firewall_mode")? {
            settings.firewall_mode = match v.as_str() {
                "blockByDefault" => FirewallMode::BlockByDefault,
                _ => FirewallMode::AllowByDefault,
            };
        }
        if let Some(v) = self.get_setting("prompt_new_apps")? {
            settings.prompt_new_apps = v == "true";
        }
        if let Some(v) = self.get_setting("close_to_tray")? {
            settings.close_to_tray = v != "false";
        }
        if let Some(v) = self.get_setting("onboarding_done")? {
            settings.onboarding_done = v == "true";
        }
        if let Some(v) = self.get_setting("tray_hint_shown")? {
            settings.tray_hint_shown = v == "true";
        }
        if let Some(v) = self.get_setting("monthly_cap_gb")? {
            if let Ok(parsed) = v.parse::<f64>() {
                settings.budget.monthly_cap_gb = parsed.max(1.0);
            }
        }
        if let Some(v) = self.get_setting("daily_cap_gb")? {
            if let Ok(parsed) = v.parse::<f64>() {
                settings.budget.daily_cap_gb = parsed.max(0.1);
            }
        }
        if let Some(v) = self.get_setting("warn_at_percent")? {
            if let Ok(parsed) = v.parse::<u8>() {
                settings.budget.warn_at_percent = parsed.clamp(10, 100);
            }
        }
        if let Some(v) = self.get_setting("auto_block_on_cap")? {
            settings.budget.auto_block_on_cap = v == "true";
        }

        Ok(settings)
    }

    /// Persists global firewall & budget settings atomically.
    pub fn save_settings(&mut self, settings: &PersistedSettings) -> Result<(), String> {
        let mode_str = match settings.firewall_mode {
            FirewallMode::AllowByDefault => "allowByDefault",
            FirewallMode::BlockByDefault => "blockByDefault",
        };
        let pairs = [
            ("firewall_enabled", settings.firewall_enabled.to_string()),
            ("firewall_mode", mode_str.to_string()),
            ("prompt_new_apps", settings.prompt_new_apps.to_string()),
            ("close_to_tray", settings.close_to_tray.to_string()),
            ("onboarding_done", settings.onboarding_done.to_string()),
            ("tray_hint_shown", settings.tray_hint_shown.to_string()),
            ("monthly_cap_gb", settings.budget.monthly_cap_gb.to_string()),
            ("daily_cap_gb", settings.budget.daily_cap_gb.to_string()),
            ("warn_at_percent", settings.budget.warn_at_percent.to_string()),
            (
                "auto_block_on_cap",
                settings.budget.auto_block_on_cap.to_string(),
            ),
        ];

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Failed to begin settings transaction: {e}"))?;
        for (k, v) in &pairs {
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| format!("Failed to save setting '{k}': {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit settings transaction: {e}"))
    }

    fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .map_err(|e| format!("Failed to read setting '{key}': {e}"))
    }

    /// Loads every previously seen executable along with its saved rule and daily cap.
    pub fn load_apps(&self) -> Result<Vec<PersistedApp>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, exe_name, exe_path, rule, daily_cap_mb
                 FROM apps",
            )
            .map_err(|e| format!("Failed to prepare load_apps query: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let name: String = row.get(1)?;
                let exe_name: String = row.get(2)?;
                let exe_path: String = row.get(3)?;
                let rule_str: String = row.get(4)?;
                let cap_i64: Option<i64> = row.get(5)?;

                let rule = match rule_str.as_str() {
                    "allow" => RuleAction::Allow,
                    "block" => RuleAction::Block,
                    _ => RuleAction::Inherit,
                };
                let daily_cap_mb = cap_i64.and_then(|v| if v > 0 { Some(v as u64) } else { None });

                Ok(PersistedApp {
                    app: ScannedApp {
                        id,
                        name,
                        exe_name,
                        exe_path,
                        process_count: 0,
                    },
                    rule,
                    daily_cap_mb,
                })
            })
            .map_err(|e| format!("Failed to query apps table: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("Failed to decode app row: {e}"))?);
        }
        Ok(out)
    }

    /// Inserts or updates discovered app metadata without overwriting its saved rule or cap.
    pub fn upsert_apps_batch<'a, I>(&mut self, apps: I, seen_ms: u64) -> Result<(), String>
    where
        I: IntoIterator<Item = &'a ScannedApp>,
    {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Failed to begin apps transaction: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO apps (id, name, exe_name, exe_path, last_seen_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        exe_name = excluded.exe_name,
                        exe_path = excluded.exe_path,
                        last_seen_ms = excluded.last_seen_ms",
                )
                .map_err(|e| format!("Failed to prepare upsert_apps statement: {e}"))?;

            for app in apps {
                stmt.execute(params![
                    app.id,
                    app.name,
                    app.exe_name,
                    app.exe_path,
                    seen_ms as i64
                ])
                .map_err(|e| format!("Failed to upsert app '{}': {e}", app.id))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit apps transaction: {e}"))
    }

    /// Saves an explicit rule (`allow`, `block`, or `inherit`) for an application.
    pub fn save_rule(&self, app: &ScannedApp, rule: RuleAction, seen_ms: u64) -> Result<(), String> {
        let rule_str = match rule {
            RuleAction::Allow => "allow",
            RuleAction::Block => "block",
            RuleAction::Inherit => "inherit",
        };
        self.conn
            .execute(
                "INSERT INTO apps (id, name, exe_name, exe_path, rule, last_seen_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                    rule = excluded.rule,
                    last_seen_ms = excluded.last_seen_ms",
                params![
                    app.id,
                    app.name,
                    app.exe_name,
                    app.exe_path,
                    rule_str,
                    seen_ms as i64
                ],
            )
            .map_err(|e| format!("Failed to save rule for '{}': {e}", app.id))?;
        Ok(())
    }

    /// Saves or clears a per-app daily MB cap.
    pub fn save_daily_cap(
        &self,
        app: &ScannedApp,
        daily_cap_mb: Option<u64>,
        seen_ms: u64,
    ) -> Result<(), String> {
        let cap_val = daily_cap_mb.map(|v| v as i64);
        self.conn
            .execute(
                "INSERT INTO apps (id, name, exe_name, exe_path, daily_cap_mb, last_seen_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                    daily_cap_mb = excluded.daily_cap_mb,
                    last_seen_ms = excluded.last_seen_ms",
                params![
                    app.id,
                    app.name,
                    app.exe_name,
                    app.exe_path,
                    cap_val,
                    seen_ms as i64
                ],
            )
            .map_err(|e| format!("Failed to save daily cap for '{}': {e}", app.id))?;
        Ok(())
    }

    /// Resets every saved per-app rule back to `inherit` (used by Emergency Reset).
    pub fn clear_all_rules(&self) -> Result<(), String> {
        self.conn
            .execute("UPDATE apps SET rule = 'inherit'", [])
            .map_err(|e| format!("Failed to clear rules: {e}"))?;
        Ok(())
    }

    /// Adds download/upload byte deltas for a batch of apps on `date` (`YYYY-MM-DD`)
    /// inside a single transaction.
    pub fn add_usage_batch(
        &mut self,
        date: &str,
        deltas: &[(String, u64, u64)],
    ) -> Result<(), String> {
        if deltas.is_empty() {
            return Ok(());
        }

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Failed to begin usage transaction: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO daily_usage (date, app_id, download_bytes, upload_bytes)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(date, app_id) DO UPDATE SET
                        download_bytes = download_bytes + excluded.download_bytes,
                        upload_bytes   = upload_bytes   + excluded.upload_bytes",
                )
                .map_err(|e| format!("Failed to prepare add_usage statement: {e}"))?;

            for (app_id, down, up) in deltas {
                if *down == 0 && *up == 0 {
                    continue;
                }
                stmt.execute(params![date, app_id, *down as i64, *up as i64])
                    .map_err(|e| format!("Failed to add usage for '{app_id}': {e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit usage transaction: {e}"))
    }

    /// Loads per-app `(download_bytes, upload_bytes)` totals for a given date (`YYYY-MM-DD`).
    pub fn load_daily_usage(&self, date: &str) -> Result<HashMap<String, (u64, u64)>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT app_id, download_bytes, upload_bytes
                 FROM daily_usage
                 WHERE date = ?1",
            )
            .map_err(|e| format!("Failed to prepare load_daily_usage: {e}"))?;

        let rows = stmt
            .query_map(params![date], |row| {
                let app_id: String = row.get(0)?;
                let down: i64 = row.get(1)?;
                let up: i64 = row.get(2)?;
                Ok((app_id, (down.max(0) as u64, up.max(0) as u64)))
            })
            .map_err(|e| format!("Failed to query daily_usage: {e}"))?;

        let mut map = HashMap::new();
        for item in rows {
            let (id, bytes) = item.map_err(|e| format!("Failed to decode usage row: {e}"))?;
            map.insert(id, bytes);
        }
        Ok(map)
    }

    /// Sums total bytes (download + upload) across all apps for a month prefix (`YYYY-MM`).
    pub fn load_month_total_bytes(&self, year_month: &str) -> Result<u64, String> {
        let pattern = format!("{year_month}%");
        let total: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(SUM(download_bytes + upload_bytes), 0)
                 FROM daily_usage
                 WHERE date LIKE ?1",
                params![pattern],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to sum monthly usage: {e}"))?;
        Ok(total.max(0) as u64)
    }

    /// Returns a contiguous `days`-long daily usage timeline ending on `today` (oldest -> newest),
    /// filling quiet days with zeros so charts always render a clean X-axis.
    pub fn load_daily_history(
        &self,
        today: NaiveDate,
        days: u32,
    ) -> Result<Vec<DailyUsagePoint>, String> {
        let clamped_days = days.clamp(1, 90);
        let start = today - Duration::days((clamped_days - 1) as i64);
        let start_str = start.format("%Y-%m-%d").to_string();
        let end_str = today.format("%Y-%m-%d").to_string();

        let mut stmt = self
            .conn
            .prepare(
                "SELECT date,
                        COALESCE(SUM(download_bytes), 0),
                        COALESCE(SUM(upload_bytes), 0)
                 FROM daily_usage
                 WHERE date >= ?1 AND date <= ?2
                 GROUP BY date",
            )
            .map_err(|e| format!("Failed to prepare load_daily_history: {e}"))?;

        let mut by_date: HashMap<String, (u64, u64)> = HashMap::new();
        let rows = stmt
            .query_map(params![start_str, end_str], |row| {
                let d: String = row.get(0)?;
                let down: i64 = row.get(1)?;
                let up: i64 = row.get(2)?;
                Ok((d, (down.max(0) as u64, up.max(0) as u64)))
            })
            .map_err(|e| format!("Failed to query daily history: {e}"))?;

        for item in rows {
            let (d, pair) = item.map_err(|e| format!("Failed to decode history row: {e}"))?;
            by_date.insert(d, pair);
        }

        let mut series = Vec::with_capacity(clamped_days as usize);
        for offset in 0..clamped_days {
            let day = start + Duration::days(offset as i64);
            let date_str = day.format("%Y-%m-%d").to_string();
            let (download_bytes, upload_bytes) = by_date.get(&date_str).copied().unwrap_or((0, 0));
            series.push(DailyUsagePoint {
                date: date_str,
                download_bytes,
                upload_bytes,
            });
        }

        Ok(series)
    }
}

/// Returns today's local calendar date.
pub fn local_today() -> NaiveDate {
    Local::now().date_naive()
}

/// Formats a `NaiveDate` as `YYYY-MM-DD` for daily SQLite keys.
pub fn format_date_key(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// Formats a `NaiveDate` as `YYYY-MM` for monthly SQLite queries.
pub fn format_month_prefix(date: NaiveDate) -> String {
    date.format("%Y-%m").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_app(id: &str, name: &str) -> ScannedApp {
        ScannedApp {
            id: id.to_string(),
            name: name.to_string(),
            exe_name: format!("{}.exe", name.to_lowercase()),
            exe_path: id.to_string(),
            process_count: 1,
        }
    }

    #[test]
    fn settings_round_trip_through_sqlite() {
        let mut store = GaugeStore::open_in_memory().expect("open memory db");
        let custom = PersistedSettings {
            firewall_enabled: false,
            firewall_mode: FirewallMode::BlockByDefault,
            prompt_new_apps: true,
            close_to_tray: false,
            onboarding_done: true,
            tray_hint_shown: true,
            budget: DataBudgetConfig {
                monthly_cap_gb: 250.0,
                daily_cap_gb: 8.5,
                warn_at_percent: 75,
                auto_block_on_cap: true,
            },
        };
        store.save_settings(&custom).expect("save settings");

        let loaded = store.load_settings().expect("load settings");
        assert_eq!(loaded, custom);
    }

    #[test]
    fn rules_caps_and_clear_persist_cleanly() {
        let mut store = GaugeStore::open_in_memory().expect("open memory db");
        let chrome = test_app(r"c:\apps\chrome.exe", "Chrome");
        store.upsert_apps_batch([&chrome], 1000).unwrap();
        store.save_rule(&chrome, RuleAction::Block, 1001).unwrap();
        store.save_daily_cap(&chrome, Some(750), 1002).unwrap();

        let loaded = store.load_apps().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].rule, RuleAction::Block);
        assert_eq!(loaded[0].daily_cap_mb, Some(750));

        store.clear_all_rules().unwrap();
        let after_clear = store.load_apps().unwrap();
        assert_eq!(after_clear[0].rule, RuleAction::Inherit);
        assert_eq!(after_clear[0].daily_cap_mb, Some(750));
    }

    #[test]
    fn daily_and_monthly_usage_accumulate_and_fill_history_gaps() {
        let mut store = GaugeStore::open_in_memory().expect("open memory db");
        let day1 = NaiveDate::from_ymd_opt(2026, 12, 26).unwrap();
        let day3 = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();

        store
            .add_usage_batch(
                &format_date_key(day1),
                &[(r"c:\apps\chrome.exe".to_string(), 1_000, 200)],
            )
            .unwrap();
        store
            .add_usage_batch(
                &format_date_key(day3),
                &[
                    (r"c:\apps\chrome.exe".to_string(), 5_000, 1_000),
                    (r"c:\apps\steam.exe".to_string(), 2_000, 500),
                ],
            )
            .unwrap();
        // Second batch on day3 should increment, not overwrite.
        store
            .add_usage_batch(
                &format_date_key(day3),
                &[(r"c:\apps\chrome.exe".to_string(), 500, 100)],
            )
            .unwrap();

        let today_map = store.load_daily_usage(&format_date_key(day3)).unwrap();
        assert_eq!(today_map.get(r"c:\apps\chrome.exe"), Some(&(5_500, 1_100)));
        assert_eq!(today_map.get(r"c:\apps\steam.exe"), Some(&(2_000, 500)));

        let month_total = store
            .load_month_total_bytes(&format_month_prefix(day3))
            .unwrap();
        assert_eq!(month_total, 1_200 + 6_600 + 2_500);

        let history = store.load_daily_history(day3, 3).unwrap();
        assert_eq!(history.len(), 3);
        assert_eq!(history[0].date, "2026-12-26");
        assert_eq!(history[0].download_bytes, 1_000);
        // Middle day had zero traffic -> filled cleanly with 0s.
        assert_eq!(history[1].date, "2026-12-27");
        assert_eq!(history[1].download_bytes, 0);
        assert_eq!(history[2].date, "2026-12-28");
        assert_eq!(history[2].download_bytes, 7_500);
        assert_eq!(history[2].upload_bytes, 1_600);
    }
}
