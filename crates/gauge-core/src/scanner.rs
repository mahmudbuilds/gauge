use std::collections::HashMap;
use std::path::Path;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Raw metadata about a discovered executable from the live OS process table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedApp {
    pub id: String,
    pub name: String,
    pub exe_name: String,
    pub exe_path: String,
    pub process_count: usize,
}

/// Reusable OS process scanner that keeps one `sysinfo::System` buffer across ticks
/// so background scans stay fast and can run completely outside `GaugeEngine`'s mutex.
pub struct ProcessScanner {
    system: System,
}

impl Default for ProcessScanner {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessScanner {
    pub fn new() -> Self {
        Self {
            system: System::new(),
        }
    }

    pub fn scan(&mut self) -> HashMap<String, ScannedApp> {
        let refresh = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet);
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
        collect_grouped_apps(&self.system)
    }
}

/// Scans currently running processes on Windows and groups them by executable path.
///
/// Educational note:
/// In Rust, returning `HashMap<String, ScannedApp>` transfers ownership of the map
/// directly to the caller with zero garbage-collection overhead.
pub fn scan_running_apps() -> HashMap<String, ScannedApp> {
    let mut scanner = ProcessScanner::new();
    scanner.scan()
}

fn collect_grouped_apps(system: &System) -> HashMap<String, ScannedApp> {
    let mut grouped: HashMap<String, ScannedApp> = HashMap::new();

    for process in system.processes().values() {
        let Some(exe_path_ref) = process.exe() else {
            // System idle / protected kernel processes don't expose a path without elevation.
            continue;
        };

        let raw_path = exe_path_ref.to_string_lossy().trim().to_string();
        if raw_path.is_empty() {
            continue;
        }

        let normalized_id = normalize_exe_id(&raw_path);
        let exe_name = extract_exe_name(exe_path_ref);
        let friendly_name = prettify_app_name(&exe_name);

        grouped
            .entry(normalized_id.clone())
            .and_modify(|entry| entry.process_count += 1)
            .or_insert_with(|| ScannedApp {
                id: normalized_id,
                name: friendly_name,
                exe_name,
                exe_path: raw_path,
                process_count: 1,
            });
    }

    grouped
}

/// Normalizes a Windows path into a case-insensitive canonical key.
pub fn normalize_exe_id(path: &str) -> String {
    path.trim().replace('/', "\\").to_lowercase()
}

fn extract_exe_name(path: &Path) -> String {
    path.file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown.exe".to_string())
}

/// Turns an executable filename like `"msedge.exe"` or `"discord_app.exe"` into a
/// cleaner display label (e.g. `"Microsoft Edge"`, `"Discord App"`).
pub fn prettify_app_name(exe_name: &str) -> String {
    let stem = exe_name
        .strip_suffix(".exe")
        .or_else(|| exe_name.strip_suffix(".EXE"))
        .unwrap_or(exe_name);

    match stem.to_lowercase().as_str() {
        "msedge" => return "Microsoft Edge".to_string(),
        "chrome" => return "Google Chrome".to_string(),
        "firefox" => return "Firefox".to_string(),
        "brave" => return "Brave Browser".to_string(),
        "code" => return "Visual Studio Code".to_string(),
        "explorer" => return "Windows Explorer".to_string(),
        "svchost" => return "Windows Service Host".to_string(),
        "discord" => return "Discord".to_string(),
        "spotify" => return "Spotify".to_string(),
        "steam" => return "Steam".to_string(),
        "onedrive" => return "OneDrive".to_string(),
        "teams" | "ms-teams" => return "Microsoft Teams".to_string(),
        "windowsterminal" => return "Windows Terminal".to_string(),
        "powershell" | "pwsh" => return "PowerShell".to_string(),
        "searchhost" => return "Windows Search".to_string(),
        "runtimebroker" => return "Runtime Broker".to_string(),
        _ => {}
    }

    stem.split(['_', '-', '.'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}
