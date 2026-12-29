//! Windows Filtering Platform (WFP) dynamic firewall engine.
//!
//! Educational note — how Gauge filters traffic cleanly *without* a kernel driver
//! and *without* ever locking you out of the internet:
//! 1. We open a WFP session with `FWPM_SESSION_FLAG_DYNAMIC`. Every sublayer and
//!    filter added through a dynamic session is **automatically deleted by Windows**
//!    if Gauge exits, crashes, or is terminated in Task Manager.
//! 2. We register one dedicated sublayer (`GAUGE_SUBLAYER_GUID`) with high weight so
//!    Gauge rules stay isolated from Windows Defender Firewall and VPN rules.
//! 3. Inside that sublayer we maintain a clean 3-tier priority hierarchy across
//!    all 4 ALE layers (Outbound + Inbound, IPv4 + IPv6):
//!    - Weight 15: Loopback (`127.0.0.1` / `::1`) is ALWAYS permitted so local apps
//!      and WebView2/localhost dev servers never break.
//!    - Weight 10: Explicit per-app `Allow` or `Block` rules matched by
//!      `FWPM_CONDITION_ALE_APP_ID` (`FwpmGetAppIdFromFileName0`).
//!    - Weight  1: In `BlockByDefault` mode, a catch-all `Block` rule catches any
//!      executable without an explicit Weight-10 `Allow` rule.
//! 4. Every policy sync runs inside a WFP transaction (`FwpmTransactionBegin0` ->
//!    `FwpmTransactionCommit0`), so filters swap atomically with zero half-applied state.

use crate::model::FirewallMode;

/// Returns `true` if the current Windows process is running with Administrator elevation.
///
/// Checking `TokenElevation` directly avoids subtle OS cases where `FwpmEngineOpen0`
/// succeeds read-only or `StartTraceW` returns `ERROR_ALREADY_EXISTS` for a non-admin process.
pub fn is_process_elevated() -> bool {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use std::mem::size_of;
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::Security::{
            GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION::default();
            let mut out_len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elevation as *mut TOKEN_ELEVATION as *mut c_void),
                size_of::<TOKEN_ELEVATION>() as u32,
                &mut out_len,
            )
            .is_ok();
            let _ = CloseHandle(token);
            ok && elevation.TokenIsElevated != 0
        }
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// Runtime health of the OS packet-filtering backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FirewallBackendStatus {
    /// Dynamic WFP session is open and actively enforcing rules in the Windows kernel.
    ActiveWfp,
    /// Gauge is running without Administrator privileges (WFP requires elevation).
    ElevationRequired,
    /// Running in pure-Rust preview/test mode (no OS firewall session opened).
    Preview,
    /// WFP failed to open with an unexpected Win32 error.
    Error,
}

/// Action for a single per-executable WFP rule in a compiled policy plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilterVerdict {
    Allow,
    Block,
}

/// One executable rule compiled from `GaugeEngine` state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppFilterSpec {
    pub app_id: String,
    pub exe_path: String,
    pub verdict: FilterVerdict,
    pub reason: String,
}

/// Deterministic, OS-independent firewall plan compiled from `GaugeEngine`.
///
/// Keeping policy compilation pure Rust lets us unit-test every edge case
/// (allowlist vs blocklist, paused firewall, daily-cap auto-block, loopback bypass)
/// without modifying the host machine's live firewall!
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirewallPolicyPlan {
    pub enabled: bool,
    pub mode: FirewallMode,
    /// Always allow loopback traffic when filtering is active.
    pub allow_loopback: bool,
    /// Optional path to Gauge's own executable so `BlockByDefault` never blocks Gauge itself.
    pub self_exe_path: Option<String>,
    /// Explicit per-app Allow/Block filters to install at Weight 10.
    pub app_filters: Vec<AppFilterSpec>,
}

impl FirewallPolicyPlan {
    /// Returns an empty, inactive plan (installs zero WFP filters).
    pub fn disabled() -> Self {
        Self {
            enabled: false,
            mode: FirewallMode::AllowByDefault,
            allow_loopback: true,
            self_exe_path: None,
            app_filters: Vec::new(),
        }
    }

    /// Returns whether this plan requires any WFP filters to be installed at all.
    pub fn requires_filters(&self) -> bool {
        if !self.enabled {
            return false;
        }
        matches!(self.mode, FirewallMode::BlockByDefault) || !self.app_filters.is_empty()
    }
}

/// Summary returned after syncing a `FirewallPolicyPlan` to Windows WFP.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WfpSyncReport {
    /// Number of WFP filter objects currently installed in our dynamic sublayer.
    pub active_filter_count: usize,
    /// Number of app paths skipped (e.g., virtual `"System"` pseudo-process or deleted `.exe`).
    pub skipped_apps: usize,
}

/// Manages a crash-safe dynamic Windows Filtering Platform session.
#[derive(Debug)]
pub struct WfpController {
    status: FirewallBackendStatus,
    note: String,
    active_filter_count: usize,
    #[cfg(windows)]
    session: Option<win_wfp::DynamicWfpSession>,
}

impl WfpController {
    /// Opens a live dynamic WFP session on Windows.
    /// Never panics: if not elevated, falls back gracefully to `ElevationRequired`.
    pub fn open_live() -> Self {
        #[cfg(windows)]
        {
            match win_wfp::DynamicWfpSession::open() {
                Ok(session) => Self {
                    status: FirewallBackendStatus::ActiveWfp,
                    note: "Dynamic Windows Filtering Platform (WFP) session active".to_string(),
                    active_filter_count: 0,
                    session: Some(session),
                },
                Err(win_wfp::WfpOpenError::AccessDenied) => Self {
                    status: FirewallBackendStatus::ElevationRequired,
                    note: "Run Gauge as Administrator to enable live WFP packet filtering"
                        .to_string(),
                    active_filter_count: 0,
                    session: None,
                },
                Err(win_wfp::WfpOpenError::Win32(code, msg)) => Self {
                    status: FirewallBackendStatus::Error,
                    note: format!("WFP unavailable ({msg}, error 0x{code:08x})"),
                    active_filter_count: 0,
                    session: None,
                },
            }
        }

        #[cfg(not(windows))]
        {
            Self::new_preview()
        }
    }

    /// Creates a no-op preview controller (used in unit tests and non-Windows platforms).
    pub fn new_preview() -> Self {
        Self {
            status: FirewallBackendStatus::Preview,
            note: "Preview mode — WFP packet filtering not attached".to_string(),
            active_filter_count: 0,
            #[cfg(windows)]
            session: None,
        }
    }

    pub fn status(&self) -> FirewallBackendStatus {
        self.status
    }

    pub fn note(&self) -> &str {
        &self.note
    }

    pub fn active_filter_count(&self) -> usize {
        self.active_filter_count
    }

    /// Atomically reconciles the Windows WFP sublayer to match `plan`.
    pub fn sync(&mut self, plan: &FirewallPolicyPlan) -> Result<WfpSyncReport, String> {
        #[cfg(windows)]
        if let Some(session) = self.session.as_mut() {
            let report = session.sync(plan)?;
            self.active_filter_count = report.active_filter_count;
            return Ok(report);
        }

        // Preview / non-elevated mode: compute expected count without touching the OS.
        let expected = estimate_filter_count(plan);
        self.active_filter_count = 0;
        Ok(WfpSyncReport {
            active_filter_count: 0,
            skipped_apps: if expected > 0 { 0 } else { 0 },
        })
    }

    /// Immediately removes all Gauge WFP filters (used by Emergency Reset and shutdown).
    pub fn clear_all(&mut self) -> Result<(), String> {
        let _ = self.sync(&FirewallPolicyPlan::disabled())?;
        Ok(())
    }

    /// Closes the dynamic WFP session (Windows also auto-cleans every dynamic filter).
    pub fn close(&mut self) {
        #[cfg(windows)]
        if let Some(mut session) = self.session.take() {
            session.close();
        }
        self.active_filter_count = 0;
    }

    /// Drains executable paths recently dropped by Gauge's Weight-1 `BlockByDefault`
    /// catch-all filter (via `FwpmNetEventSubscribe1`) so the engine can raise
    /// "New app wants internet" prompts even before any bytes leave the PC.
    pub fn drain_default_blocked_paths(&self) -> Vec<String> {
        #[cfg(windows)]
        if let Some(session) = self.session.as_ref() {
            return session.drain_default_blocked_paths();
        }
        Vec::new()
    }
}

/// Converts a Windows kernel NT device path (like `\device\harddiskvolume3\apps\foo.exe`)
/// into a standard DOS drive path (`C:\apps\foo.exe`) using a `(dos_drive, nt_prefix)` table.
pub fn nt_device_path_to_dos_path(
    nt_path: &str,
    drive_map: &[(String, String)],
) -> Option<String> {
    let trimmed = nt_path.trim().trim_end_matches('\0');
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    for (drive, nt_prefix) in drive_map {
        let prefix_lower = nt_prefix.to_lowercase();
        if let Some(rest) = lower.strip_prefix(&prefix_lower) {
            if rest.is_empty() || rest.starts_with('\\') {
                let original_rest = &trimmed[nt_prefix.len()..];
                return Some(format!("{drive}{original_rest}"));
            }
        }
    }
    None
}

/// Decodes a WFP `FWP_BYTE_BLOB` (`FWPM_NET_EVENT_HEADER2.appId`) UTF-16LE byte slice
/// into a clean Rust `String`.
pub fn decode_wfp_app_id_bytes(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 2 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .take_while(|&u| u != 0)
        .collect();
    if units.is_empty() {
        return None;
    }
    Some(String::from_utf16_lossy(&units))
}

impl Drop for WfpController {
    fn drop(&mut self) {
        self.close();
    }
}

/// Estimates how many WFP filter objects (across all 4 ALE IPv4/IPv6 layers) a plan produces.
pub fn estimate_filter_count(plan: &FirewallPolicyPlan) -> usize {
    if !plan.requires_filters() {
        return 0;
    }
    const LAYERS: usize = 4; // Outbound V4/V6 + Inbound V4/V6
    let mut rules_per_layer = 0usize;

    if plan.allow_loopback {
        rules_per_layer += 1;
    }
    if matches!(plan.mode, FirewallMode::BlockByDefault) {
        rules_per_layer += 1; // Catch-all block at Weight 1
        if plan.self_exe_path.is_some() {
            rules_per_layer += 1; // Self-permit at Weight 15
        }
    }
    rules_per_layer += plan.app_filters.len();

    rules_per_layer * LAYERS
}

#[cfg(windows)]
mod win_wfp {
    use std::collections::HashSet;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SUCCESS, HANDLE};
    use windows::Win32::NetworkManagement::WindowsFilteringPlatform::{
        FWP_ACTION_BLOCK, FWP_ACTION_PERMIT, FWP_BYTE_BLOB, FWP_BYTE_BLOB_TYPE,
        FWP_CONDITION_FLAG_IS_LOOPBACK, FWP_MATCH_EQUAL, FWP_MATCH_FLAGS_ALL_SET, FWP_UINT8,
        FWP_UINT32, FWP_VALUE0, FWPM_ACTION0, FWPM_CONDITION_ALE_APP_ID, FWPM_CONDITION_FLAGS,
        FWPM_DISPLAY_DATA0, FWPM_ENGINE_COLLECT_NET_EVENTS, FWPM_FILTER0, FWPM_FILTER_CONDITION0,
        FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT, FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWPM_NET_EVENT_FLAG_APP_ID_SET,
        FWPM_NET_EVENT_SUBSCRIPTION0, FWPM_NET_EVENT_TYPE_CLASSIFY_DROP, FWPM_NET_EVENT2,
        FWPM_SESSION0, FWPM_SESSION_FLAG_DYNAMIC, FWPM_SUBLAYER0, FwpmEngineClose0,
        FwpmEngineOpen0, FwpmEngineSetOption0, FwpmFilterAdd0, FwpmFilterDeleteById0,
        FwpmFreeMemory0, FwpmGetAppIdFromFileName0, FwpmNetEventSubscribe1,
        FwpmNetEventUnsubscribe0, FwpmSubLayerAdd0, FwpmTransactionAbort0, FwpmTransactionBegin0,
        FwpmTransactionCommit0,
    };
    use windows::Win32::Security::PSECURITY_DESCRIPTOR;
    use windows::Win32::Storage::FileSystem::QueryDosDeviceW;
    use windows::Win32::System::Rpc::RPC_C_AUTHN_WINNT;
    use windows::core::{GUID, PCWSTR, PWSTR};

    use super::{
        FilterVerdict, FirewallPolicyPlan, WfpSyncReport, decode_wfp_app_id_bytes,
        nt_device_path_to_dos_path,
    };

    /// Stable GUID identifying Gauge's isolated WFP sublayer.
    const GAUGE_SUBLAYER_GUID: GUID = GUID::from_u128(0x7c41_a92e_4f5d_4b81_9c62_8e3d_51b0_2a94);

    /// Filter layers enforced for every rule: outbound + inbound, IPv4 + IPv6.
    const ENFORCED_LAYERS: [GUID; 4] = [
        FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        FWPM_LAYER_ALE_AUTH_CONNECT_V6,
        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
        FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
    ];

    const WEIGHT_BYPASS: u8 = 15; // Loopback & Gauge self-permit
    const WEIGHT_APP_RULE: u8 = 10; // Explicit per-app Allow / Block / Cap-exceeded
    const WEIGHT_DEFAULT_BLOCK: u8 = 1; // BlockByDefault catch-all

    const FWP_E_ALREADY_EXISTS: u32 = 0x8032_0009;

    pub enum WfpOpenError {
        AccessDenied,
        Win32(u32, &'static str),
    }

    /// Shared state accessed from the WFP `FwpmNetEventSubscribe1` callback thread.
    #[derive(Debug)]
    struct DropCallbackState {
        default_block_ids: Mutex<HashSet<u64>>,
        dropped_paths: Mutex<HashSet<String>>,
        drive_map: Vec<(String, String)>,
    }

    #[derive(Debug)]
    pub struct DynamicWfpSession {
        engine: HANDLE,
        installed_filter_ids: Vec<u64>,
        net_event_handle: HANDLE,
        callback_state: Arc<DropCallbackState>,
        callback_ctx_addr: usize,
        closed: bool,
    }

    // `HANDLE` represents an OS WFP engine handle owned exclusively by `DynamicWfpSession`
    // and only accessed behind `GaugeEngine`'s `Mutex`.
    unsafe impl Send for DynamicWfpSession {}

    impl DynamicWfpSession {
        pub fn open() -> Result<Self, WfpOpenError> {
            // Check elevation up front: on Windows 10/11 `FwpmEngineOpen0` succeeds
            // read-only for standard users and only fails later at `FwpmSubLayerAdd0`.
            if !super::is_process_elevated() {
                return Err(WfpOpenError::AccessDenied);
            }

            let mut session_name = to_wide("Gauge Dynamic Firewall Session");
            let mut session_desc =
                to_wide("Auto-cleaned dynamic WFP session managed by Gauge");

            let mut session = FWPM_SESSION0::default();
            session.displayData = FWPM_DISPLAY_DATA0 {
                name: PWSTR(session_name.as_mut_ptr()),
                description: PWSTR(session_desc.as_mut_ptr()),
            };
            // Dynamic session guarantees Windows drops every filter automatically on crash/exit.
            session.flags = FWPM_SESSION_FLAG_DYNAMIC;

            let mut engine = HANDLE::default();
            let err = unsafe {
                FwpmEngineOpen0(
                    PCWSTR::null(),
                    RPC_C_AUTHN_WINNT,
                    None,
                    Some(&session),
                    &mut engine,
                )
            };

            if err == ERROR_ACCESS_DENIED.0 || err == 0x8032_0001 {
                return Err(WfpOpenError::AccessDenied);
            }
            if err != ERROR_SUCCESS.0 {
                return Err(WfpOpenError::Win32(err, "FwpmEngineOpen0 failed"));
            }

            // Register our dedicated sublayer inside this dynamic session.
            let mut sublayer_name = to_wide("Gauge Firewall Sublayer");
            let mut sublayer_desc = to_wide("Per-application allow/block rules managed by Gauge");
            let mut sublayer = FWPM_SUBLAYER0::default();
            sublayer.subLayerKey = GAUGE_SUBLAYER_GUID;
            sublayer.displayData = FWPM_DISPLAY_DATA0 {
                name: PWSTR(sublayer_name.as_mut_ptr()),
                description: PWSTR(sublayer_desc.as_mut_ptr()),
            };
            // High sublayer weight so Gauge's decision takes precedence cleanly.
            sublayer.weight = 0xFFFE;

            let sub_err = unsafe {
                FwpmSubLayerAdd0(engine, &sublayer, PSECURITY_DESCRIPTOR::default())
            };
            if sub_err == ERROR_ACCESS_DENIED.0 || sub_err == 0x8032_0001 {
                unsafe {
                    let _ = FwpmEngineClose0(engine);
                }
                return Err(WfpOpenError::AccessDenied);
            }
            if sub_err != ERROR_SUCCESS.0 && sub_err != FWP_E_ALREADY_EXISTS {
                unsafe {
                    let _ = FwpmEngineClose0(engine);
                }
                return Err(WfpOpenError::Win32(sub_err, "FwpmSubLayerAdd0 failed"));
            }

            // Enable WFP net-event collection and subscribe to drops caused by our
            // Weight-1 `BlockByDefault` catch-all filter so blocked unlisted apps raise prompts.
            let callback_state = Arc::new(DropCallbackState {
                default_block_ids: Mutex::new(HashSet::new()),
                dropped_paths: Mutex::new(HashSet::new()),
                drive_map: build_dos_drive_map(),
            });

            let mut net_event_handle = HANDLE::default();
            let mut callback_ctx_addr = 0usize;

            unsafe {
                let mut enable_val = FWP_VALUE0::default();
                enable_val.r#type = FWP_UINT32;
                enable_val.Anonymous.uint32 = 1;
                let _ = FwpmEngineSetOption0(engine, FWPM_ENGINE_COLLECT_NET_EVENTS, &enable_val);

                let ctx_ptr = Box::into_raw(Box::new(Arc::clone(&callback_state))) as *mut c_void;
                let subscription = FWPM_NET_EVENT_SUBSCRIPTION0::default();
                let sub_res = FwpmNetEventSubscribe1(
                    engine,
                    &subscription,
                    Some(wfp_net_event_callback),
                    Some(ctx_ptr),
                    &mut net_event_handle,
                );
                if sub_res == ERROR_SUCCESS.0 && net_event_handle.0 != 0 {
                    callback_ctx_addr = ctx_ptr as usize;
                } else {
                    let _ = Box::from_raw(ctx_ptr as *mut Arc<DropCallbackState>);
                    net_event_handle = HANDLE::default();
                }
            }

            Ok(Self {
                engine,
                installed_filter_ids: Vec::new(),
                net_event_handle,
                callback_state,
                callback_ctx_addr,
                closed: false,
            })
        }

        pub fn drain_default_blocked_paths(&self) -> Vec<String> {
            match self.callback_state.dropped_paths.lock() {
                Ok(mut set) => set.drain().collect(),
                Err(_) => Vec::new(),
            }
        }

        pub fn sync(&mut self, plan: &FirewallPolicyPlan) -> Result<WfpSyncReport, String> {
            if self.closed {
                return Err("WFP session is closed".to_string());
            }

            let tx_begin = unsafe { FwpmTransactionBegin0(self.engine, 0) };
            if tx_begin != ERROR_SUCCESS.0 {
                return Err(format!("FwpmTransactionBegin0 failed: 0x{tx_begin:08x}"));
            }

            let sync_result = self.apply_inside_transaction(plan);
            match sync_result {
                Ok((new_ids, default_block_ids, skipped_apps)) => {
                    let commit_err = unsafe { FwpmTransactionCommit0(self.engine) };
                    if commit_err != ERROR_SUCCESS.0 {
                        unsafe {
                            let _ = FwpmTransactionAbort0(self.engine);
                        }
                        return Err(format!("FwpmTransactionCommit0 failed: 0x{commit_err:08x}"));
                    }
                    let active_filter_count = new_ids.len();
                    self.installed_filter_ids = new_ids;
                    if let Ok(mut guard) = self.callback_state.default_block_ids.lock() {
                        *guard = default_block_ids;
                    }
                    Ok(WfpSyncReport {
                        active_filter_count,
                        skipped_apps,
                    })
                }
                Err(err) => {
                    unsafe {
                        let _ = FwpmTransactionAbort0(self.engine);
                    }
                    Err(err)
                }
            }
        }

        fn apply_inside_transaction(
            &mut self,
            plan: &FirewallPolicyPlan,
        ) -> Result<(Vec<u64>, HashSet<u64>, usize), String> {
            // 1. Delete all previously installed Gauge filters in this transaction.
            for &filter_id in &self.installed_filter_ids {
                let _ = unsafe { FwpmFilterDeleteById0(self.engine, filter_id) };
            }

            if !plan.requires_filters() {
                return Ok((Vec::new(), HashSet::new(), 0));
            }

            let mut new_ids: Vec<u64> = Vec::new();
            let mut default_block_ids: HashSet<u64> = HashSet::new();
            let mut skipped_apps: usize = 0;

            // 2. Weight 15: Always permit loopback traffic so localhost & WebView2 never break.
            if plan.allow_loopback {
                self.add_loopback_permit_filters(&mut new_ids)?;
            }

            // 3. Weight 15: In BlockByDefault mode, always permit Gauge's own executable.
            if matches!(plan.mode, crate::model::FirewallMode::BlockByDefault) {
                if let Some(self_exe) = plan.self_exe_path.as_deref() {
                    let _ = self.add_app_filters(
                        self_exe,
                        FilterVerdict::Allow,
                        WEIGHT_BYPASS,
                        "Gauge Self-Permit",
                        &mut new_ids,
                    );
                }
            }

            // 4. Weight 10: Explicit per-app Allow / Block / Auto-blocked rules.
            for spec in &plan.app_filters {
                if !is_filterable_exe_path(&spec.exe_path) {
                    skipped_apps += 1;
                    continue;
                }
                match self.add_app_filters(
                    &spec.exe_path,
                    spec.verdict,
                    WEIGHT_APP_RULE,
                    &spec.reason,
                    &mut new_ids,
                ) {
                    Ok(true) => {}
                    Ok(false) => skipped_apps += 1,
                    Err(e) => return Err(e),
                }
            }

            // 5. Weight 1: Catch-all Block filter when in strict BlockByDefault mode.
            if matches!(plan.mode, crate::model::FirewallMode::BlockByDefault) {
                let start_idx = new_ids.len();
                self.add_default_block_filters(&mut new_ids)?;
                for &id in &new_ids[start_idx..] {
                    default_block_ids.insert(id);
                }
            }

            Ok((new_ids, default_block_ids, skipped_apps))
        }

        fn add_loopback_permit_filters(&self, out_ids: &mut Vec<u64>) -> Result<(), String> {
            let mut cond = FWPM_FILTER_CONDITION0::default();
            cond.fieldKey = FWPM_CONDITION_FLAGS;
            cond.matchType = FWP_MATCH_FLAGS_ALL_SET;
            cond.conditionValue.r#type = FWP_UINT32;
            cond.conditionValue.Anonymous.uint32 = FWP_CONDITION_FLAG_IS_LOOPBACK;

            let mut conditions = [cond];
            for layer in ENFORCED_LAYERS {
                let id = self.add_single_filter(
                    layer,
                    "Gauge Loopback Permit",
                    "Always permit loopback traffic",
                    FilterVerdict::Allow,
                    WEIGHT_BYPASS,
                    &mut conditions,
                )?;
                out_ids.push(id);
            }
            Ok(())
        }

        fn add_default_block_filters(&self, out_ids: &mut Vec<u64>) -> Result<(), String> {
            let mut empty: [FWPM_FILTER_CONDITION0; 0] = [];
            for layer in ENFORCED_LAYERS {
                let id = self.add_single_filter(
                    layer,
                    "Gauge Default Block",
                    "Block-by-default allowlist catch-all",
                    FilterVerdict::Block,
                    WEIGHT_DEFAULT_BLOCK,
                    &mut empty,
                )?;
                out_ids.push(id);
            }
            Ok(())
        }

        fn add_app_filters(
            &self,
            exe_path: &str,
            verdict: FilterVerdict,
            weight: u8,
            reason: &str,
            out_ids: &mut Vec<u64>,
        ) -> Result<bool, String> {
            let wide_path = to_wide(exe_path);
            let mut app_id_blob: *mut FWP_BYTE_BLOB = std::ptr::null_mut();

            let err = unsafe {
                FwpmGetAppIdFromFileName0(PCWSTR(wide_path.as_ptr()), &mut app_id_blob)
            };
            if err != ERROR_SUCCESS.0 || app_id_blob.is_null() {
                // Path might be a deleted/transient binary or virtual pseudo-process; skip cleanly.
                return Ok(false);
            }

            let mut cond = FWPM_FILTER_CONDITION0::default();
            cond.fieldKey = FWPM_CONDITION_ALE_APP_ID;
            cond.matchType = FWP_MATCH_EQUAL;
            cond.conditionValue.r#type = FWP_BYTE_BLOB_TYPE;
            cond.conditionValue.Anonymous.byteBlob = app_id_blob;

            let mut conditions = [cond];
            let label = match verdict {
                FilterVerdict::Allow => "Gauge Allow App",
                FilterVerdict::Block => "Gauge Block App",
            };

            let add_result = (|| -> Result<(), String> {
                for layer in ENFORCED_LAYERS {
                    let id = self.add_single_filter(
                        layer,
                        label,
                        reason,
                        verdict,
                        weight,
                        &mut conditions,
                    )?;
                    out_ids.push(id);
                }
                Ok(())
            })();

            unsafe {
                let mut ptr = app_id_blob as *mut c_void;
                FwpmFreeMemory0(&mut ptr);
            }

            add_result?;
            Ok(true)
        }

        fn add_single_filter(
            &self,
            layer_key: GUID,
            name: &str,
            description: &str,
            verdict: FilterVerdict,
            weight: u8,
            conditions: &mut [FWPM_FILTER_CONDITION0],
        ) -> Result<u64, String> {
            let mut name_w = to_wide(name);
            let mut desc_w = to_wide(description);

            let mut filter = FWPM_FILTER0::default();
            filter.displayData = FWPM_DISPLAY_DATA0 {
                name: PWSTR(name_w.as_mut_ptr()),
                description: PWSTR(desc_w.as_mut_ptr()),
            };
            filter.layerKey = layer_key;
            filter.subLayerKey = GAUGE_SUBLAYER_GUID;
            filter.weight.r#type = FWP_UINT8;
            filter.weight.Anonymous.uint8 = weight;
            filter.numFilterConditions = conditions.len() as u32;
            filter.filterCondition = if conditions.is_empty() {
                std::ptr::null_mut()
            } else {
                conditions.as_mut_ptr()
            };
            filter.action = FWPM_ACTION0 {
                r#type: match verdict {
                    FilterVerdict::Allow => FWP_ACTION_PERMIT,
                    FilterVerdict::Block => FWP_ACTION_BLOCK,
                },
                ..Default::default()
            };
            if matches!(verdict, FilterVerdict::Block) {
                // Hard block prevents lower-weight filters from overriding our Block verdict.
                filter.flags = FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT;
            }

            let mut filter_id: u64 = 0;
            let err = unsafe {
                FwpmFilterAdd0(
                    self.engine,
                    &filter,
                    PSECURITY_DESCRIPTOR::default(),
                    Some(&mut filter_id),
                )
            };
            if err != ERROR_SUCCESS.0 {
                return Err(format!("FwpmFilterAdd0 failed ({name}): 0x{err:08x}"));
            }
            Ok(filter_id)
        }

        pub fn close(&mut self) {
            if self.closed {
                return;
            }
            self.closed = true;
            unsafe {
                if self.net_event_handle.0 != 0 {
                    let _ = FwpmNetEventUnsubscribe0(self.engine, self.net_event_handle);
                    self.net_event_handle = HANDLE::default();
                }
                if self.callback_ctx_addr != 0 {
                    // Safe to reclaim after FwpmNetEventUnsubscribe0 returns: no more callbacks run.
                    let _ = Box::from_raw(self.callback_ctx_addr as *mut Arc<DropCallbackState>);
                    self.callback_ctx_addr = 0;
                }
                let _ = FwpmEngineClose0(self.engine);
            }
            self.installed_filter_ids.clear();
        }
    }

    impl Drop for DynamicWfpSession {
        fn drop(&mut self) {
            self.close();
        }
    }

    unsafe extern "system" fn wfp_net_event_callback(
        context: *mut c_void,
        event: *const FWPM_NET_EVENT2,
    ) {
        if context.is_null() || event.is_null() {
            return;
        }
        let ev = unsafe { &*event };
        if ev.r#type != FWPM_NET_EVENT_TYPE_CLASSIFY_DROP {
            return;
        }
        let drop_ptr = unsafe { ev.Anonymous.classifyDrop };
        if drop_ptr.is_null() {
            return;
        }
        let drop_info = unsafe { &*drop_ptr };
        if drop_info.isLoopback.as_bool() {
            return;
        }

        let state = unsafe { &*(context as *const Arc<DropCallbackState>) };
        let is_our_default_block = state
            .default_block_ids
            .lock()
            .map(|ids| ids.contains(&drop_info.filterId))
            .unwrap_or(false);
        if !is_our_default_block {
            return;
        }

        if (ev.header.flags & FWPM_NET_EVENT_FLAG_APP_ID_SET) == 0
            || ev.header.appId.data.is_null()
            || ev.header.appId.size < 2
        {
            return;
        }
        let raw_bytes = unsafe {
            std::slice::from_raw_parts(ev.header.appId.data, ev.header.appId.size as usize)
        };
        let Some(nt_path) = decode_wfp_app_id_bytes(raw_bytes) else {
            return;
        };
        let Some(dos_path) = nt_device_path_to_dos_path(&nt_path, &state.drive_map) else {
            return;
        };

        if let Ok(mut queue) = state.dropped_paths.lock() {
            if queue.len() < 128 {
                queue.insert(dos_path);
            }
        }
    }

    fn build_dos_drive_map() -> Vec<(String, String)> {
        let mut map = Vec::new();
        let mut buf = vec![0u16; 512];
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:", letter as char);
            let drive_w = to_wide(&drive);
            let len = unsafe { QueryDosDeviceW(PCWSTR(drive_w.as_ptr()), Some(&mut buf)) };
            if len > 0 {
                let first_end = buf[..len as usize]
                    .iter()
                    .position(|&u| u == 0)
                    .unwrap_or(len as usize);
                if first_end > 0 {
                    let nt_prefix = String::from_utf16_lossy(&buf[..first_end]);
                    map.push((drive, nt_prefix));
                }
            }
        }
        // Match longest NT prefix first.
        map.sort_by(|a, b| b.1.len().cmp(&a.1.len()));
        map
    }

    fn to_wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn is_filterable_exe_path(path: &str) -> bool {
        let p = Path::new(path);
        p.is_absolute() && p.exists()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_or_empty_allow_by_default_plan_needs_zero_filters() {
        assert!(!FirewallPolicyPlan::disabled().requires_filters());
        assert_eq!(estimate_filter_count(&FirewallPolicyPlan::disabled()), 0);

        let allow_all = FirewallPolicyPlan {
            enabled: true,
            mode: FirewallMode::AllowByDefault,
            allow_loopback: true,
            self_exe_path: Some(r"C:\gauge\gauge.exe".to_string()),
            app_filters: Vec::new(),
        };
        assert!(!allow_all.requires_filters());
        assert_eq!(estimate_filter_count(&allow_all), 0);
    }

    #[test]
    fn block_by_default_and_per_app_rules_estimate_exact_layer_counts() {
        let blocklist = FirewallPolicyPlan {
            enabled: true,
            mode: FirewallMode::AllowByDefault,
            allow_loopback: true,
            self_exe_path: None,
            app_filters: vec![AppFilterSpec {
                app_id: r"c:\apps\updater.exe".to_string(),
                exe_path: r"C:\Apps\updater.exe".to_string(),
                verdict: FilterVerdict::Block,
                reason: "Blocked by user".to_string(),
            }],
        };
        // (1 loopback + 1 app block) * 4 ALE layers = 8
        assert_eq!(estimate_filter_count(&blocklist), 8);

        let allowlist = FirewallPolicyPlan {
            enabled: true,
            mode: FirewallMode::BlockByDefault,
            allow_loopback: true,
            self_exe_path: Some(r"C:\gauge\gauge.exe".to_string()),
            app_filters: vec![AppFilterSpec {
                app_id: r"c:\apps\firefox.exe".to_string(),
                exe_path: r"C:\Apps\firefox.exe".to_string(),
                verdict: FilterVerdict::Allow,
                reason: "Allowed by user".to_string(),
            }],
        };
        // (1 loopback + 1 self-permit + 1 app allow + 1 catch-all block) * 4 layers = 16
        assert_eq!(estimate_filter_count(&allowlist), 16);
    }

    #[test]
    fn preview_controller_syncs_and_clears_without_error() {
        let mut controller = WfpController::new_preview();
        assert_eq!(controller.status(), FirewallBackendStatus::Preview);

        let report = controller
            .sync(&FirewallPolicyPlan::disabled())
            .expect("preview sync");
        assert_eq!(report.active_filter_count, 0);
        controller.clear_all().expect("clear preview");
    }

    #[test]
    fn converts_wfp_nt_device_app_id_into_dos_path() {
        let nt_str = r"\device\harddiskvolume3\program files\google\chrome\application\chrome.exe";
        let utf16_bytes: Vec<u8> = nt_str
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(|u| u.to_le_bytes())
            .collect();

        let decoded = decode_wfp_app_id_bytes(&utf16_bytes).expect("decode appId blob");
        assert_eq!(decoded, nt_str);

        let drives = vec![
            ("C:".to_string(), r"\Device\HarddiskVolume3".to_string()),
            ("D:".to_string(), r"\Device\HarddiskVolume4".to_string()),
        ];
        let dos = nt_device_path_to_dos_path(&decoded, &drives).expect("resolve drive letter");
        assert_eq!(
            dos,
            r"C:\program files\google\chrome\application\chrome.exe"
        );
    }
}
