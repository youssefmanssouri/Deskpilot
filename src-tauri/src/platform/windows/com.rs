//! COM helpers shared by the modules that call the Windows shell.

use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::core::PWSTR;

/// Initializes COM (single-threaded apartment) for the current thread and undoes it on drop.
///
/// If the thread already belongs to another apartment (`RPC_E_CHANGED_MODE`), COM is
/// usable as is and must not be uninitialized by us.
pub(super) struct ComApartment {
    owns_init: bool,
}

impl ComApartment {
    pub(super) fn enter() -> Result<Self, String> {
        // SAFETY: plain COM initialization for the calling thread.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == RPC_E_CHANGED_MODE {
            return Ok(Self { owns_init: false });
        }
        // S_OK and S_FALSE both require a matching CoUninitialize.
        hr.ok()
            .map(|_| Self { owns_init: true })
            .map_err(|e| format!("COM initialization failed ({:#010x}).", e.code().0))
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.owns_init {
            // SAFETY: balances the successful CoInitializeEx above on the same thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Runs `f` on a new thread with its own COM apartment and waits for the result.
pub(super) fn on_com_thread<T: Send + 'static>(
    name: &str,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    std::thread::Builder::new()
        .name(name.to_string())
        .spawn(move || {
            let _com = ComApartment::enter()?;
            f()
        })
        .map_err(|_| "Could not start the Windows worker thread.".to_string())?
        .join()
        .map_err(|_| "The Windows worker thread stopped unexpectedly.".to_string())?
}

/// Copies and frees a COM-allocated wide string.
pub(super) fn take_pwstr(p: PWSTR) -> Option<String> {
    if p.is_null() {
        return None;
    }
    // SAFETY: `p` is a valid NUL-terminated string allocated by the shell with
    // CoTaskMemAlloc; it is read once and then freed exactly once.
    let s = unsafe { p.to_string().ok() };
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}
