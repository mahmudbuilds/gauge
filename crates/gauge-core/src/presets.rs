//! Curated one-click Data Saver presets for metered connections and mobile hotspots.
//!
//! Educational note:
//! Matching by lowercase executable filename (`exe_name`) keeps presets portable across
//! Windows installations regardless of drive letter or `Program Files` vs `AppData` path,
//! while still enforcing rules per full normalized `.exe` path in SQLite and WFP.

use serde::{Deserialize, Serialize};

use crate::scanner::ScannedApp;

/// Static definition of a built-in Data Saver preset.
pub struct PresetDefinition {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub exe_names: &'static [&'static str],
}

/// Built-in presets tailored to stop common silent bandwidth burners on Windows.
pub const BUILTIN_PRESETS: &[PresetDefinition] = &[
    PresetDefinition {
        id: "telemetry",
        name: "Windows Telemetry & Crash Reports",
        description: "Blocks diagnostic collectors and crash uploaders that quietly transmit data in the background.",
        exe_names: &[
            "compattelrunner.exe",
            "diagtrack.exe",
            "devicecensus.exe",
            "wermgr.exe",
            "werfault.exe",
            "usoclient.exe",
        ],
    },
    PresetDefinition {
        id: "updaters",
        name: "Background Auto-Updaters",
        description: "Pauses Windows Update workers, browser updaters, and driver updater daemons while on metered data.",
        exe_names: &[
            "googleupdate.exe",
            "microsoftedgeupdate.exe",
            "adobearm.exe",
            "tiworker.exe",
            "trustedinstaller.exe",
            "mousocoreworker.exe",
            "wuauclt.exe",
            "nvcontainer.exe",
        ],
    },
    PresetDefinition {
        id: "cloud-sync",
        name: "Cloud Sync & Store Apps",
        description: "Stops OneDrive, Dropbox, Google Drive, iCloud, and Microsoft Store background transfers.",
        exe_names: &[
            "onedrive.exe",
            "onedrivestandaloneupdater.exe",
            "dropbox.exe",
            "googledrivefs.exe",
            "icloudservices.exe",
            "winstore.app.exe",
        ],
    },
    PresetDefinition {
        id: "game-launchers",
        name: "Game Launchers & Patchers",
        description: "Prevents Steam, Epic, Battle.net, EA, and Riot clients from pulling multi-GB patches automatically.",
        exe_names: &[
            "steam.exe",
            "steamwebhelper.exe",
            "epicgameslauncher.exe",
            "epicwebhelper.exe",
            "eadesktop.exe",
            "battle.net.exe",
            "riotclientservices.exe",
            "xboxpcapp.exe",
        ],
    },
];

/// Summary of a preset evaluated against the executables discovered on this PC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSaverPreset {
    pub id: String,
    pub name: String,
    pub description: String,
    pub exe_patterns: Vec<String>,
    pub matched_apps: usize,
    pub blocked_apps: usize,
}

/// Result returned when applying or reverting a Data Saver preset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetApplyResult {
    pub preset_id: String,
    pub blocked: bool,
    pub affected_count: usize,
    pub affected_apps: Vec<String>,
}

/// Finds a built-in preset definition by ID.
pub fn find_preset(preset_id: &str) -> Option<&'static PresetDefinition> {
    BUILTIN_PRESETS.iter().find(|p| p.id == preset_id)
}

/// Returns true if `app` matches any executable name in `preset`.
pub fn matches_preset(app: &ScannedApp, preset: &PresetDefinition) -> bool {
    let lower = app.exe_name.to_lowercase();
    preset.exe_names.iter().any(|&pat| pat == lower)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::normalize_exe_id;

    #[test]
    fn preset_matching_is_case_insensitive() {
        let onedrive = ScannedApp {
            id: normalize_exe_id(r"C:\Users\User\AppData\Local\Microsoft\OneDrive\OneDrive.exe"),
            name: "OneDrive".to_string(),
            exe_name: "OneDrive.exe".to_string(),
            exe_path: r"C:\Users\User\AppData\Local\Microsoft\OneDrive\OneDrive.exe".to_string(),
            process_count: 1,
        };
        let cloud = find_preset("cloud-sync").expect("cloud-sync preset");
        let games = find_preset("game-launchers").expect("game-launchers preset");

        assert!(matches_preset(&onedrive, cloud));
        assert!(!matches_preset(&onedrive, games));
    }
}
