//! Portable JSON configuration export and import for Gauge.
//!
//! Educational note:
//! Exporting your firewall rules, per-app daily caps, and data budget to a clean,
//! versioned JSON file lets you back up your configuration or copy it to a new PC
//! without copying raw SQLite database files.

use serde::{Deserialize, Serialize};

use crate::model::{DataBudgetConfig, FirewallMode, RuleAction};

pub const BACKUP_FORMAT_VERSION: u32 = 1;

/// One application's exported firewall rule and/or daily MB cap.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAppRule {
    pub id: String,
    pub name: String,
    pub exe_name: String,
    pub exe_path: String,
    pub rule: RuleAction,
    pub daily_cap_mb: Option<u64>,
}

/// Versioned portable backup of a Gauge user's firewall & budget configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GaugeConfigBackup {
    pub version: u32,
    pub exported_at_ms: u64,
    pub firewall_mode: FirewallMode,
    pub budget: DataBudgetConfig,
    pub apps: Vec<BackupAppRule>,
}

/// Summary returned after importing a Gauge JSON configuration backup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub imported_rules: usize,
    pub imported_caps: usize,
    pub budget_updated: bool,
}

impl GaugeConfigBackup {
    pub fn to_pretty_json(&self) -> Result<String, String> {
        serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize Gauge configuration: {e}"))
    }

    pub fn from_json(json: &str) -> Result<Self, String> {
        let parsed: Self = serde_json::from_str(json)
            .map_err(|e| format!("Invalid Gauge backup JSON: {e}"))?;
        if parsed.version == 0 || parsed.version > BACKUP_FORMAT_VERSION {
            return Err(format!(
                "Unsupported Gauge backup version {} (expected 1..={BACKUP_FORMAT_VERSION})",
                parsed.version
            ));
        }
        Ok(parsed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsupported_backup_version() {
        let bad = r#"{
            "version": 99,
            "exportedAtMs": 0,
            "firewallMode": "allowByDefault",
            "budget": { "monthlyCapGb": 100, "dailyCapGb": 5, "warnAtPercent": 80, "autoBlockOnCap": false },
            "apps": []
        }"#;
        assert!(GaugeConfigBackup::from_json(bad).is_err());
    }
}
