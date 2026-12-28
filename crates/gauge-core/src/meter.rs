//! Real-time Windows per-app network byte metering via ETW (Event Tracing for Windows),
//! plus a direct Win32 `GetIfTable2` adapter-counter fallback when running non-elevated.
//!
//! Educational note — why both ETW and `GetIfTable2`?
//! - **Administrator mode (ETW):** Opens a dedicated kernel network session (`GaugeNetworkMonitor`)
//!   that receives TCP & UDP Send/Recv events with `(PID, byte_count)` for every app.
//! - **Standard User mode (`GetIfTable2`):** Queries Windows IP Helper directly for live
//!   `InOctets` / `OutOctets` on active non-loopback, non-filter hardware adapters (like Wi-Fi 6
//!   or Ethernet). Unlike `sysinfo::Networks`'s heuristic, this works cleanly even when VPN or
//!   antivirus NDIS filter drivers are installed.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::model::MeteringStatus;
use crate::scanner::{ScannedApp, normalize_exe_id, prettify_app_name};
use crate::wfp::is_process_elevated;

/// Direction of a kernel TCP/UDP traffic event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrafficDirection {
    Download,
    Upload,
}

/// Decoded per-packet/per-buffer network event from ETW.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetEvent {
    pub pid: u32,
    pub bytes: u64,
    pub direction: TrafficDirection,
}

/// One sampling interval drained from `NetworkMeter`.
#[derive(Debug, Default)]
pub struct MeterSample {
    /// Per-executable `(download_bytes, upload_bytes)` observed since the previous tick.
    pub per_app_deltas: HashMap<String, (u64, u64)>,
    /// Any newly resolved executables seen for the first time during this tick.
    pub newly_seen_apps: HashMap<String, ScannedApp>,
    /// PC-wide `(down_bps, up_bps)` from Win32 adapter counters when ETW is inactive.
    pub system_fallback_rates: Option<(u64, u64)>,
}

/// Microsoft-Windows-Kernel-Network TcpIp MOF provider GUID:
/// `{9a280ac0-c8e0-11d1-84e2-00c04fb998a2}`
pub const TCPIP_PROVIDER_DATA: (u32, u16, u16, [u8; 8]) = (
    0x9a28_0ac0,
    0xc8e0,
    0x11d1,
    [0x84, 0xe2, 0x00, 0xc0, 0x4f, 0xb9, 0x98, 0xa2],
);

/// Microsoft-Windows-Kernel-Network UdpIp MOF provider GUID:
/// `{bf3a50c5-a9c9-4988-a005-2df0b7c80f80}`
pub const UDPIP_PROVIDER_DATA: (u32, u16, u16, [u8; 8]) = (
    0xbf3a_50c5,
    0xa9c9,
    0x4988,
    [0xa0, 0x05, 0x2d, 0xf0, 0xb7, 0xc8, 0x0f, 0x80],
);

/// Pure-Rust decoder for Windows Kernel TcpIp/UdpIp MOF event payloads.
///
/// Both IPv4 (`TypeGroup1`, opcodes 10/11) and IPv6 (`TypeGroup2`, opcodes 26/27)
/// start with:
/// - bytes `0..4`: `PID: u32` (little-endian)
/// - bytes `4..8`: `size: u32` (little-endian byte count)
pub fn parse_kernel_network_event(
    provider: (u32, u16, u16, [u8; 8]),
    opcode: u8,
    header_pid: u32,
    user_data: &[u8],
) -> Option<NetEvent> {
    if provider != TCPIP_PROVIDER_DATA && provider != UDPIP_PROVIDER_DATA {
        return None;
    }

    let direction = match opcode {
        // TCP/UDP Send (IPv4 = 10, IPv6 = 26)
        10 | 26 => TrafficDirection::Upload,
        // TCP/UDP Recv (IPv4 = 11, IPv6 = 27)
        11 | 27 => TrafficDirection::Download,
        _ => return None,
    };

    if user_data.len() < 8 {
        return None;
    }

    let payload_pid = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
    let size = u32::from_le_bytes([user_data[4], user_data[5], user_data[6], user_data[7]]) as u64;
    if size == 0 {
        return None;
    }

    let pid = if payload_pid != 0 {
        payload_pid
    } else {
        header_pid
    };

    Some(NetEvent {
        pid,
        bytes: size,
        direction,
    })
}

/// Tracks PC-wide `(InOctets, OutOctets)` deltas using Windows IP Helper `GetIfTable2`.
#[derive(Debug, Default)]
pub struct AdapterCounter {
    last_totals: Option<(u64, u64)>,
}

impl AdapterCounter {
    pub fn new() -> Self {
        Self {
            last_totals: read_windows_adapter_totals(),
        }
    }

    /// Reads current adapter byte totals and returns `(down_bps, up_bps)` since the last call.
    pub fn sample_rates(&mut self, elapsed_secs: f64) -> (u64, u64) {
        let Some((in_now, out_now)) = read_windows_adapter_totals() else {
            return (0, 0);
        };
        let (down_delta, up_delta) = match self.last_totals {
            Some((in_prev, out_prev)) => (
                in_now.saturating_sub(in_prev),
                out_now.saturating_sub(out_prev),
            ),
            None => (0, 0),
        };
        self.last_totals = Some((in_now, out_now));

        let secs = elapsed_secs.max(0.1);
        (
            (down_delta as f64 / secs).round() as u64,
            (up_delta as f64 / secs).round() as u64,
        )
    }
}

/// Sums `(InOctets, OutOctets)` across all active, non-loopback, non-filter Windows adapters.
pub fn read_windows_adapter_totals() -> Option<(u64, u64)> {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use windows::Win32::Foundation::ERROR_SUCCESS;
        use windows::Win32::NetworkManagement::IpHelper::{
            FreeMibTable, GetIfTable2, IF_TYPE_SOFTWARE_LOOPBACK, MIB_IF_TABLE2,
        };
        use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;

        unsafe {
            let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
            if GetIfTable2(&mut table) != ERROR_SUCCESS || table.is_null() {
                return None;
            }

            let count = (*table).NumEntries as usize;
            let rows_ptr = (*table).Table.as_ptr();

            let mut hw_in = 0u64;
            let mut hw_out = 0u64;
            let mut hw_found = false;

            let mut any_in = 0u64;
            let mut any_out = 0u64;

            for i in 0..count {
                let row = &*rows_ptr.add(i);
                if row.OperStatus != IfOperStatusUp || row.Type == IF_TYPE_SOFTWARE_LOOPBACK {
                    continue;
                }
                let flags = row.InterfaceAndOperStatusFlags._bitfield;
                let is_hardware = (flags & 0x01) != 0;
                let is_filter = (flags & 0x02) != 0;
                if is_filter {
                    continue;
                }

                if is_hardware {
                    hw_found = true;
                    hw_in = hw_in.saturating_add(row.InOctets);
                    hw_out = hw_out.saturating_add(row.OutOctets);
                } else {
                    any_in = any_in.saturating_add(row.InOctets);
                    any_out = any_out.saturating_add(row.OutOctets);
                }
            }

            FreeMibTable(table as *const c_void);

            if hw_found {
                Some((hw_in, hw_out))
            } else {
                Some((any_in, any_out))
            }
        }
    }

    #[cfg(not(windows))]
    {
        None
    }
}

/// Manages real-time ETW traffic capture (when elevated) and direct `GetIfTable2` fallback.
pub struct NetworkMeter {
    status: MeteringStatus,
    note: String,
    pid_counters: Arc<Mutex<HashMap<u32, (u64, u64)>>>,
    consumer_alive: Arc<AtomicBool>,
    pid_cache: HashMap<u32, Option<ScannedApp>>,
    adapter_counter: AdapterCounter,
    #[cfg(windows)]
    etw_session: Option<win_etw::EtwSessionHandle>,
}

impl NetworkMeter {
    /// Attempts to start live Windows ETW kernel network tracing when elevated.
    /// Never panics: if elevation is missing, falls back cleanly to `GetIfTable2` adapter speeds.
    pub fn start() -> Self {
        let pid_counters: Arc<Mutex<HashMap<u32, (u64, u64)>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let consumer_alive = Arc::new(AtomicBool::new(false));
        let adapter_counter = AdapterCounter::new();

        #[cfg(windows)]
        {
            // Check elevation up front so an orphaned ETW session never fools a standard user
            // process into thinking `ActiveEtw` succeeded (which would hide the UAC banner).
            if !is_process_elevated() {
                return Self {
                    status: MeteringStatus::ElevationRequired,
                    note: "Run Gauge as Administrator for per-app ETW tracking (showing live PC-wide speed)".to_string(),
                    pid_counters,
                    consumer_alive,
                    pid_cache: HashMap::new(),
                    adapter_counter,
                    etw_session: None,
                };
            }

            match win_etw::start_etw_session(Arc::clone(&pid_counters), Arc::clone(&consumer_alive))
            {
                Ok(handle) => Self {
                    status: MeteringStatus::ActiveEtw,
                    note: "Live per-app Windows ETW kernel network metering active".to_string(),
                    pid_counters,
                    consumer_alive,
                    pid_cache: HashMap::new(),
                    adapter_counter,
                    etw_session: Some(handle),
                },
                Err(win_etw::EtwStartError::AccessDenied) => Self {
                    status: MeteringStatus::ElevationRequired,
                    note: "Run Gauge as Administrator for per-app ETW tracking (showing live PC-wide speed)".to_string(),
                    pid_counters,
                    consumer_alive,
                    pid_cache: HashMap::new(),
                    adapter_counter,
                    etw_session: None,
                },
                Err(win_etw::EtwStartError::Win32(code, msg)) => Self {
                    status: MeteringStatus::Error,
                    note: format!("ETW unavailable ({msg}, code {code}); showing live PC-wide speed"),
                    pid_counters,
                    consumer_alive,
                    pid_cache: HashMap::new(),
                    adapter_counter,
                    etw_session: None,
                },
            }
        }

        #[cfg(not(windows))]
        {
            Self {
                status: MeteringStatus::Idle,
                note: "ETW metering is only available on Windows".to_string(),
                pid_counters,
                consumer_alive,
                pid_cache: HashMap::new(),
                adapter_counter,
            }
        }
    }

    pub fn status(&self) -> MeteringStatus {
        self.status
    }

    pub fn note(&self) -> &str {
        &self.note
    }

    /// Clears stale PID entries periodically so recycled Windows PIDs don't misattribute traffic.
    pub fn clear_pid_cache(&mut self) {
        self.pid_cache.clear();
    }

    /// Drains all traffic observed since the last call.
    pub fn drain_tick(&mut self, elapsed_secs: f64) -> MeterSample {
        let mut sample = MeterSample::default();
        let adapter_rates = self.adapter_counter.sample_rates(elapsed_secs);

        if self.status == MeteringStatus::ActiveEtw && self.consumer_alive.load(Ordering::Relaxed) {
            let drained: HashMap<u32, (u64, u64)> = {
                match self.pid_counters.lock() {
                    Ok(mut guard) => std::mem::take(&mut *guard),
                    Err(_) => HashMap::new(),
                }
            };

            for (pid, (down, up)) in drained {
                if down == 0 && up == 0 {
                    continue;
                }
                if let Some(app) = self.resolve_pid(pid) {
                    let entry = sample
                        .per_app_deltas
                        .entry(app.id.clone())
                        .or_insert((0, 0));
                    entry.0 = entry.0.saturating_add(down);
                    entry.1 = entry.1.saturating_add(up);
                    sample
                        .newly_seen_apps
                        .entry(app.id.clone())
                        .or_insert(app);
                }
            }

            // Provide adapter rates too so if ETW is momentarily between flushes or misses
            // kernel-level tunnel traffic, the live speed indicator stays accurate.
            if sample.per_app_deltas.is_empty() && (adapter_rates.0 > 0 || adapter_rates.1 > 0) {
                sample.system_fallback_rates = Some(adapter_rates);
            }
        } else {
            sample.system_fallback_rates = Some(adapter_rates);
        }

        sample
    }

    /// Stops any active Windows ETW session cleanly.
    pub fn stop(&mut self) {
        #[cfg(windows)]
        if let Some(mut handle) = self.etw_session.take() {
            handle.stop();
        }
    }

    fn resolve_pid(&mut self, pid: u32) -> Option<ScannedApp> {
        if let Some(cached) = self.pid_cache.get(&pid) {
            return cached.clone();
        }

        let resolved = lookup_pid_app(pid);
        self.pid_cache.insert(pid, resolved.clone());
        resolved
    }
}

impl Drop for NetworkMeter {
    fn drop(&mut self) {
        self.stop();
    }
}

fn build_scanned_app_from_path(raw_path: String) -> Option<ScannedApp> {
    let trimmed = raw_path.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(&trimmed);
    let exe_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown.exe".to_string());
    let name = prettify_app_name(&exe_name);
    let id = normalize_exe_id(&trimmed);

    Some(ScannedApp {
        id,
        name,
        exe_name,
        exe_path: trimmed,
        process_count: 1,
    })
}

#[cfg(windows)]
fn lookup_pid_app(pid: u32) -> Option<ScannedApp> {
    if pid == 0 {
        return None;
    }
    if pid == 4 {
        return Some(ScannedApp {
            id: "system".to_string(),
            name: "Windows System".to_string(),
            exe_name: "System".to_string(),
            exe_path: "System (NT Kernel)".to_string(),
            process_count: 1,
        });
    }

    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    use windows::core::PWSTR;

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);

        if !ok || len == 0 {
            return None;
        }
        let path_str = String::from_utf16_lossy(&buf[..len as usize]);
        build_scanned_app_from_path(path_str)
    }
}

#[cfg(not(windows))]
fn lookup_pid_app(_pid: u32) -> Option<ScannedApp> {
    None
}

#[cfg(windows)]
mod win_etw {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};

    use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_SUCCESS};
    use windows::Win32::System::Diagnostics::Etw::{
        CONTROLTRACE_HANDLE, CloseTrace, ControlTraceW, EVENT_RECORD, EVENT_TRACE_CONTROL_STOP,
        EVENT_TRACE_FLAG_NETWORK_TCPIP, EVENT_TRACE_LOGFILEW, EVENT_TRACE_PROPERTIES,
        EVENT_TRACE_REAL_TIME_MODE, EVENT_TRACE_SYSTEM_LOGGER_MODE, OpenTraceW,
        PROCESSTRACE_HANDLE, PROCESS_TRACE_MODE_EVENT_RECORD, PROCESS_TRACE_MODE_REAL_TIME,
        ProcessTrace, StartTraceW, WNODE_FLAG_TRACED_GUID,
    };
    use windows::core::{PCWSTR, PWSTR};

    use super::{TrafficDirection, parse_kernel_network_event};

    const SESSION_NAME: &str = "GaugeNetworkMonitor";
    const INVALID_TRACE_VALUE: u64 = u64::MAX;

    pub enum EtwStartError {
        AccessDenied,
        Win32(u32, &'static str),
    }

    pub struct EtwSessionHandle {
        session_name_wide: Vec<u16>,
        control_handle: CONTROLTRACE_HANDLE,
        trace_handle: PROCESSTRACE_HANDLE,
        thread: Option<JoinHandle<()>>,
        stopped: bool,
    }

    impl EtwSessionHandle {
        pub fn stop(&mut self) {
            if self.stopped {
                return;
            }
            self.stopped = true;

            unsafe {
                let mut props_buf = build_properties_buffer(&self.session_name_wide);
                let _ = ControlTraceW(
                    self.control_handle,
                    PCWSTR(self.session_name_wide.as_ptr()),
                    props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                    EVENT_TRACE_CONTROL_STOP,
                );
                if self.trace_handle.Value != INVALID_TRACE_VALUE && self.trace_handle.Value != 0 {
                    let _ = CloseTrace(self.trace_handle);
                }
            }

            if let Some(join) = self.thread.take() {
                let _ = join.join();
            }
        }
    }

    impl Drop for EtwSessionHandle {
        fn drop(&mut self) {
            self.stop();
        }
    }

    pub fn start_etw_session(
        counters: Arc<Mutex<HashMap<u32, (u64, u64)>>>,
        consumer_alive: Arc<AtomicBool>,
    ) -> Result<EtwSessionHandle, EtwStartError> {
        let session_name_wide: Vec<u16> = SESSION_NAME
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        // Stop any stale session left behind if Gauge previously crashed.
        unsafe {
            let mut stale_buf = build_properties_buffer(&session_name_wide);
            let _ = ControlTraceW(
                CONTROLTRACE_HANDLE::default(),
                PCWSTR(session_name_wide.as_ptr()),
                stale_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                EVENT_TRACE_CONTROL_STOP,
            );
        }

        let mut props_buf = build_properties_buffer(&session_name_wide);
        let mut control_handle = CONTROLTRACE_HANDLE::default();

        let start_err = unsafe {
            StartTraceW(
                &mut control_handle,
                PCWSTR(session_name_wide.as_ptr()),
                props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            )
        };

        if start_err == ERROR_ACCESS_DENIED {
            return Err(EtwStartError::AccessDenied);
        }
        if start_err != ERROR_SUCCESS && start_err != ERROR_ALREADY_EXISTS {
            return Err(EtwStartError::Win32(start_err.0, "StartTraceW failed"));
        }

        let ctx_ptr = Box::into_raw(Box::new(Arc::clone(&counters))) as *mut c_void;

        let mut logger_name_mut = session_name_wide.clone();
        let mut logfile = EVENT_TRACE_LOGFILEW::default();
        logfile.LoggerName = PWSTR(logger_name_mut.as_mut_ptr());
        logfile.Anonymous1.ProcessTraceMode =
            PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        logfile.Anonymous2.EventRecordCallback = Some(etw_event_record_callback);
        logfile.Context = ctx_ptr;

        let trace_handle = unsafe { OpenTraceW(&mut logfile) };
        if trace_handle.Value == INVALID_TRACE_VALUE {
            unsafe {
                let _ = Box::from_raw(ctx_ptr as *mut Arc<Mutex<HashMap<u32, (u64, u64)>>>);
                let mut stop_buf = build_properties_buffer(&session_name_wide);
                let _ = ControlTraceW(
                    control_handle,
                    PCWSTR(session_name_wide.as_ptr()),
                    stop_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                    EVENT_TRACE_CONTROL_STOP,
                );
            }
            return Err(EtwStartError::Win32(0, "OpenTraceW returned invalid handle"));
        }

        consumer_alive.store(true, Ordering::Relaxed);
        let alive_for_thread = Arc::clone(&consumer_alive);
        let raw_trace_val = trace_handle.Value;
        let ctx_addr = ctx_ptr as usize;
        let thread = thread::Builder::new()
            .name("gauge-etw-consumer".to_string())
            .spawn(move || {
                let handle = PROCESSTRACE_HANDLE {
                    Value: raw_trace_val,
                };
                unsafe {
                    let _ = ProcessTrace(&[handle], None, None);
                    alive_for_thread.store(false, Ordering::Relaxed);
                    let _ = Box::from_raw(ctx_addr as *mut Arc<Mutex<HashMap<u32, (u64, u64)>>>);
                }
            })
            .map_err(|_| {
                consumer_alive.store(false, Ordering::Relaxed);
                EtwStartError::Win32(0, "Failed to spawn ETW consumer thread")
            })?;

        Ok(EtwSessionHandle {
            session_name_wide,
            control_handle,
            trace_handle,
            thread: Some(thread),
            stopped: false,
        })
    }

    fn build_properties_buffer(session_name_wide: &[u16]) -> Vec<u8> {
        let name_bytes = session_name_wide.len() * size_of::<u16>();
        let header_size = size_of::<EVENT_TRACE_PROPERTIES>();
        let total_size = header_size + name_bytes + 64;
        let mut buf = vec![0u8; total_size];

        unsafe {
            let props = &mut *(buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
            props.Wnode.BufferSize = total_size as u32;
            props.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
            props.Wnode.ClientContext = 1; // QPC clock resolution
            props.BufferSize = 64; // 64 KB per ETW buffer
            props.MinimumBuffers = 4;
            props.MaximumBuffers = 32;
            props.FlushTimer = 1; // Flush every 1 second for responsive live rates
            props.LogFileMode = EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_SYSTEM_LOGGER_MODE;
            props.EnableFlags = EVENT_TRACE_FLAG_NETWORK_TCPIP;
            props.LoggerNameOffset = header_size as u32;

            // Copy the UTF-16 session name directly into the trailing buffer so
            // ControlTraceW / StartTraceW always see the initialized logger name.
            std::ptr::copy_nonoverlapping(
                session_name_wide.as_ptr() as *const u8,
                buf.as_mut_ptr().add(header_size),
                name_bytes,
            );
        }

        buf
    }

    unsafe extern "system" fn etw_event_record_callback(record: *mut EVENT_RECORD) {
        if record.is_null() {
            return;
        }
        let rec = unsafe { &*record };
        if rec.UserContext.is_null() || rec.UserData.is_null() || rec.UserDataLength < 8 {
            return;
        }

        let guid = rec.EventHeader.ProviderId;
        let provider = (guid.data1, guid.data2, guid.data3, guid.data4);
        let opcode = rec.EventHeader.EventDescriptor.Opcode;
        let header_pid = rec.EventHeader.ProcessId;
        let user_data = unsafe {
            std::slice::from_raw_parts(rec.UserData as *const u8, rec.UserDataLength as usize)
        };

        let Some(net_event) = parse_kernel_network_event(provider, opcode, header_pid, user_data)
        else {
            return;
        };

        let counters_arc =
            unsafe { &*(rec.UserContext as *const Arc<Mutex<HashMap<u32, (u64, u64)>>>) };
        if let Ok(mut map) = counters_arc.lock() {
            let entry = map.entry(net_event.pid).or_insert((0, 0));
            match net_event.direction {
                TrafficDirection::Download => {
                    entry.0 = entry.0.saturating_add(net_event.bytes);
                }
                TrafficDirection::Upload => {
                    entry.1 = entry.1.saturating_add(net_event.bytes);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mof_payload(pid: u32, size: u32) -> Vec<u8> {
        let mut buf = Vec::with_capacity(16);
        buf.extend_from_slice(&pid.to_le_bytes());
        buf.extend_from_slice(&size.to_le_bytes());
        buf.extend_from_slice(&[0u8; 8]);
        buf
    }

    #[test]
    fn parses_tcp_ipv4_and_ipv6_send_recv_events() {
        let send = parse_kernel_network_event(TCPIP_PROVIDER_DATA, 10, 999, &mof_payload(4242, 1500))
            .expect("tcp ipv4 send");
        assert_eq!(send.pid, 4242);
        assert_eq!(send.bytes, 1500);
        assert_eq!(send.direction, TrafficDirection::Upload);

        let recv6 = parse_kernel_network_event(TCPIP_PROVIDER_DATA, 27, 999, &mof_payload(0, 8192))
            .expect("tcp ipv6 recv with fallback pid");
        assert_eq!(recv6.pid, 999);
        assert_eq!(recv6.bytes, 8192);
        assert_eq!(recv6.direction, TrafficDirection::Download);
    }

    #[test]
    fn parses_udp_events_and_ignores_unrelated_providers_or_opcodes() {
        let udp_recv =
            parse_kernel_network_event(UDPIP_PROVIDER_DATA, 11, 100, &mof_payload(555, 512))
                .expect("udp ipv4 recv");
        assert_eq!(udp_recv.direction, TrafficDirection::Download);
        assert_eq!(udp_recv.bytes, 512);

        assert!(
            parse_kernel_network_event(TCPIP_PROVIDER_DATA, 12, 100, &mof_payload(555, 64))
                .is_none()
        );
        assert!(parse_kernel_network_event(TCPIP_PROVIDER_DATA, 10, 100, &[1, 2, 3]).is_none());
        assert!(
            parse_kernel_network_event((1, 2, 3, [0; 8]), 10, 100, &mof_payload(555, 512))
                .is_none()
        );
    }

    #[cfg(windows)]
    #[test]
    fn reads_real_windows_adapter_totals_via_get_if_table2() {
        let totals = read_windows_adapter_totals().expect("GetIfTable2 should succeed on Windows");
        // Any active Windows machine should return non-negative adapter octets cleanly.
        assert!(totals.0 > 0 || totals.1 > 0);
    }
}
