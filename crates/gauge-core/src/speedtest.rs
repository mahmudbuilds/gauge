//! Short, data-capped internet speed test using Windows WinHTTP.
//!
//! Educational note — why cap both duration AND total bytes?
//! Gauge is built for people managing metered connections and mobile hotspots.
//! Traditional speed tests download 100–500 MB! Gauge's speed test hard-stops at
//! **5 seconds** (or **10 MB**, whichever comes first) and can be cancelled mid-test.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const DEFAULT_DURATION_SECS: u8 = 5;
pub const MAX_DURATION_SECS: u8 = 5;
pub const MAX_TEST_BYTES: u64 = 10 * 1024 * 1024; // 10 MB hard data-saver ceiling

/// Live progress and final summary of a 5-second data-saving speed test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestProgress {
    pub running: bool,
    pub elapsed_ms: u64,
    pub max_duration_ms: u64,
    pub bytes_downloaded: u64,
    pub download_bps: u64,
    pub latency_ms: Option<u64>,
    pub cancelled: bool,
    pub error: Option<String>,
}

/// Clamps user-supplied test duration to a safe data-preserving range (`2..=5` seconds).
pub fn clamp_duration_secs(secs: Option<u8>) -> u8 {
    secs.unwrap_or(DEFAULT_DURATION_SECS).clamp(2, MAX_DURATION_SECS)
}

/// Runs a bounded HTTPS download test for at most `duration_secs` (2..=5s) or 10 MB,
/// invoking `on_progress` periodically with live throughput and returning the final result.
pub fn run_short_speed_test<F>(
    duration_secs: Option<u8>,
    cancel_flag: Arc<AtomicBool>,
    mut on_progress: F,
) -> SpeedTestProgress
where
    F: FnMut(SpeedTestProgress),
{
    let secs = clamp_duration_secs(duration_secs);
    let max_duration = Duration::from_secs(secs as u64);
    let max_duration_ms = max_duration.as_millis() as u64;

    on_progress(SpeedTestProgress {
        running: true,
        elapsed_ms: 0,
        max_duration_ms,
        bytes_downloaded: 0,
        download_bps: 0,
        latency_ms: None,
        cancelled: false,
        error: None,
    });

    #[cfg(windows)]
    {
        win_http::run_winhttp_test(max_duration, cancel_flag, on_progress)
    }

    #[cfg(not(windows))]
    {
        let _ = (max_duration, cancel_flag);
        let result = SpeedTestProgress {
            running: false,
            elapsed_ms: 0,
            max_duration_ms,
            bytes_downloaded: 0,
            download_bps: 0,
            latency_ms: None,
            cancelled: false,
            error: Some("Built-in speed test is only supported on Windows.".to_string()),
        };
        on_progress(result.clone());
        result
    }
}

#[cfg(windows)]
mod win_http {
    use std::ffi::c_void;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    use windows::Win32::Networking::WinHttp::{
        INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
        WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpReadData,
        WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetTimeouts,
    };
    use windows::core::{PCWSTR, w};

    use super::{MAX_TEST_BYTES, SpeedTestProgress};

    pub fn run_winhttp_test<F>(
        max_duration: Duration,
        cancel_flag: Arc<AtomicBool>,
        mut on_progress: F,
    ) -> SpeedTestProgress
    where
        F: FnMut(SpeedTestProgress),
    {
        let max_duration_ms = max_duration.as_millis() as u64;
        let fail = |msg: &str| {
            let res = SpeedTestProgress {
                running: false,
                elapsed_ms: 0,
                max_duration_ms,
                bytes_downloaded: 0,
                download_bps: 0,
                latency_ms: None,
                cancelled: false,
                error: Some(msg.to_string()),
            };
            res
        };

        unsafe {
            let session = WinHttpOpen(
                w!("Gauge-SpeedTest/1.0"),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                PCWSTR::null(),
                PCWSTR::null(),
                0,
            );
            if session.is_null() {
                let res = fail("Failed to initialize Windows WinHTTP session.");
                on_progress(res.clone());
                return res;
            }

            let _ = WinHttpSetTimeouts(session, 3000, 3000, 3000, 3000);

            let connect = WinHttpConnect(
                session,
                w!("speed.cloudflare.com"),
                INTERNET_DEFAULT_HTTPS_PORT,
                0,
            );
            if connect.is_null() {
                let _ = WinHttpCloseHandle(session);
                let res = fail("Could not connect to speed test server (check internet connection).");
                on_progress(res.clone());
                return res;
            }

            // Request at most 10 MB so even on gigabit links data usage stays strictly bounded.
            let request = WinHttpOpenRequest(
                connect,
                w!("GET"),
                w!("/__down?bytes=10485760"),
                PCWSTR::null(),
                PCWSTR::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE,
            );
            if request.is_null() {
                let _ = WinHttpCloseHandle(connect);
                let _ = WinHttpCloseHandle(session);
                let res = fail("Failed to open HTTPS speed test request.");
                on_progress(res.clone());
                return res;
            }

            let req_start = Instant::now();
            let sent = WinHttpSendRequest(request, None, None, 0, 0, 0).is_ok()
                && WinHttpReceiveResponse(request, std::ptr::null_mut()).is_ok();

            if !sent {
                let _ = WinHttpCloseHandle(request);
                let _ = WinHttpCloseHandle(connect);
                let _ = WinHttpCloseHandle(session);
                let res = fail("Speed test request failed (offline or blocked by firewall).");
                on_progress(res.clone());
                return res;
            }

            let latency_ms = Some(req_start.elapsed().as_millis() as u64);
            let transfer_start = Instant::now();
            let mut last_emit = transfer_start;
            let mut total_bytes: u64 = 0;
            let mut buf = vec![0u8; 32 * 1024];
            let mut cancelled = false;

            loop {
                if cancel_flag.load(Ordering::Relaxed) {
                    cancelled = true;
                    break;
                }
                if transfer_start.elapsed() >= max_duration || total_bytes >= MAX_TEST_BYTES {
                    break;
                }

                let remaining_budget = (MAX_TEST_BYTES - total_bytes).min(buf.len() as u64) as u32;
                let mut bytes_read: u32 = 0;
                let ok = WinHttpReadData(
                    request,
                    buf.as_mut_ptr() as *mut c_void,
                    remaining_budget,
                    &mut bytes_read,
                )
                .is_ok();

                if !ok || bytes_read == 0 {
                    break;
                }

                total_bytes = total_bytes.saturating_add(bytes_read as u64);

                let now = Instant::now();
                if now.duration_since(last_emit) >= Duration::from_millis(200) {
                    last_emit = now;
                    let elapsed = now.duration_since(transfer_start);
                    let bps = compute_bps(total_bytes, elapsed);
                    on_progress(SpeedTestProgress {
                        running: true,
                        elapsed_ms: elapsed.as_millis() as u64,
                        max_duration_ms,
                        bytes_downloaded: total_bytes,
                        download_bps: bps,
                        latency_ms,
                        cancelled: false,
                        error: None,
                    });
                }
            }

            let _ = WinHttpCloseHandle(request);
            let _ = WinHttpCloseHandle(connect);
            let _ = WinHttpCloseHandle(session);

            let elapsed = transfer_start.elapsed();
            let final_res = SpeedTestProgress {
                running: false,
                elapsed_ms: elapsed.as_millis() as u64,
                max_duration_ms,
                bytes_downloaded: total_bytes,
                download_bps: compute_bps(total_bytes, elapsed),
                latency_ms,
                cancelled,
                error: None,
            };
            on_progress(final_res.clone());
            final_res
        }
    }

    fn compute_bps(bytes: u64, elapsed: Duration) -> u64 {
        let secs = elapsed.as_secs_f64();
        if secs <= 0.005 {
            0
        } else {
            (bytes as f64 / secs).round() as u64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_speed_test_duration_between_2_and_5_seconds() {
        assert_eq!(clamp_duration_secs(None), 5);
        assert_eq!(clamp_duration_secs(Some(1)), 2);
        assert_eq!(clamp_duration_secs(Some(5)), 5);
        assert_eq!(clamp_duration_secs(Some(60)), 5);
    }
}
