//! Keeps Gauge to one running copy.
//!
//! Closing the window only hides Gauge, so opening it again from the Start menu must bring
//! the running copy back rather than start a second one with its own tray icon and database
//! writer.
//!
//! Educational note: the running copy owns a named Windows event, and a second copy signals it
//! and exits. The copy in the tray is often elevated while the new one isn't, and Windows
//! normally stops a standard process from signalling an elevated one. That's why the event gets
//! an explicit security descriptor. All it can ever do is open the window.

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, HLOCAL, LocalFree, WAIT_OBJECT_0,
    };
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows::Win32::System::Threading::{
        CreateEventW, INFINITE, OpenProcess, PROCESS_SYNCHRONIZE, SetEvent, WaitForSingleObject,
    };
    use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
    use windows::core::{PCWSTR, w};

    /// Interactive users may signal and wait; medium integrity is enough to do so.
    const ACCESS: PCWSTR = w!("D:(A;;GA;;;IU)(A;;GA;;;BA)(A;;GA;;;SY)S:(ML;;NW;;;ME)");
    const EVENT_NAME: PCWSTR = w!("Local\\app.gauge.desktop.show");

    /// Held for as long as this copy of Gauge runs.
    pub struct Instance(Option<HANDLE>);

    // A Windows event handle can be used from any thread.
    unsafe impl Send for Instance {}

    impl Instance {
        /// Returns `None` when another copy is running, after asking it to show its window.
        pub fn claim() -> Option<Self> {
            unsafe {
                let mut descriptor = PSECURITY_DESCRIPTOR::default();
                let described = ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    ACCESS,
                    SDDL_REVISION_1,
                    &mut descriptor,
                    None,
                )
                .is_ok();
                let attributes = SECURITY_ATTRIBUTES {
                    nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                    lpSecurityDescriptor: descriptor.0,
                    bInheritHandle: false.into(),
                };
                let event = CreateEventW(
                    described.then_some(&attributes as *const _),
                    false,
                    false,
                    EVENT_NAME,
                );
                let exists = GetLastError() == ERROR_ALREADY_EXISTS;
                if described {
                    let _ = LocalFree(HLOCAL(descriptor.0));
                }

                match event {
                    Ok(handle) if exists => {
                        let _ = AllowSetForegroundWindow(ASFW_ANY);
                        let _ = SetEvent(handle);
                        let _ = CloseHandle(handle);
                        None
                    }
                    Ok(handle) => Some(Self(Some(handle))),
                    // Better a second copy than no Gauge at all.
                    Err(_) => Some(Self(None)),
                }
            }
        }

        /// Calls `on_open` each time another copy is started. Blocks; run it on its own thread.
        pub fn listen(self, on_open: impl Fn()) {
            let Some(handle) = self.0 else { return };
            while unsafe { WaitForSingleObject(handle, INFINITE) } == WAIT_OBJECT_0 {
                on_open();
            }
        }
    }

    pub fn wait_for_exit(pid: u32) {
        unsafe {
            if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                WaitForSingleObject(process, 10_000);
                let _ = CloseHandle(process);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Instance;

    impl Instance {
        pub fn claim() -> Option<Self> {
            Some(Self)
        }

        pub fn listen(self, _on_open: impl Fn()) {}
    }

    pub fn wait_for_exit(_pid: u32) {}
}

pub use imp::Instance;

/// Passed to the elevated copy so it waits for the copy it replaces to close.
pub const WAIT_ARG: &str = "--wait-for-pid";

/// During "Restart as Administrator", waits for the previous copy to finish shutting down.
pub fn wait_for_previous() {
    let mut args = std::env::args().skip_while(|arg| arg != WAIT_ARG).skip(1);
    if let Some(pid) = args.next().and_then(|pid| pid.parse().ok()) {
        imp::wait_for_exit(pid);
    }
}
