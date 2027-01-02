//! Listing open application windows and switching to one of them.
//!
//! Reads window titles and program paths only, never what is inside a window. DeskPilot moves one
//! only when the user asks (see `window_layout`), and asks one to close only when the user wants
//! that (see `app_work`).

use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{INPUT, INPUT_MOUSE, SendInput};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GA_ROOTOWNER, GW_OWNER, GWL_EXSTYLE, GetAncestor, GetForegroundWindow,
    GetShellWindow, GetWindow, GetWindowLongW, GetWindowTextW, GetWindowThreadProcessId,
    HWND_NOTOPMOST, HWND_TOPMOST, IsIconic, IsWindowVisible, SW_RESTORE, SWP_ASYNCWINDOWPOS,
    SWP_NOMOVE, SWP_NOSIZE, SetForegroundWindow, SetWindowPos, ShowWindowAsync, SwitchToThisWindow,
    WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};
use windows_sys::core::BOOL;

/// More windows than anyone has open; a bound against a misbehaving program.
const MAX_WINDOWS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenWindow {
    /// Window handle and process ID. Both must still match when switching.
    pub handle: usize,
    pub process_id: u32,
    pub title: String,
    /// Full path of the program, when Windows allows reading it. Never sent to the UI.
    pub program: Option<String>,
}

/// Windows a user would see in Alt+Tab, front to back, without DeskPilot's own.
pub fn list_open_windows() -> Vec<OpenWindow> {
    unsafe extern "system" fn collect(hwnd: HWND, out: LPARAM) -> BOOL {
        // SAFETY: `out` is the vector passed to EnumWindows below, which outlives the call and
        // is only used from this thread.
        let out = unsafe { &mut *(out as *mut Vec<OpenWindow>) };
        if let Some(window) = describe_window(hwnd) {
            out.push(window);
        }
        i32::from(out.len() < MAX_WINDOWS)
    }
    let mut windows: Vec<OpenWindow> = Vec::new();
    // SAFETY: the callback matches WNDENUMPROC and `windows` lives until EnumWindows returns.
    unsafe { EnumWindows(Some(collect), &raw mut windows as LPARAM) };
    windows
}

fn describe_window(hwnd: HWND) -> Option<OpenWindow> {
    // SAFETY: read-only queries. A window that closes in between only makes them fail.
    unsafe {
        if IsWindowVisible(hwnd) == 0 || hwnd == GetShellWindow() {
            return None;
        }
        let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let owned = !GetWindow(hwnd, GW_OWNER).is_null();
        if style & WS_EX_TOOLWINDOW != 0 || (owned && style & WS_EX_APPWINDOW == 0) {
            return None;
        }
        // "Cloaked" windows count as visible but are not on screen, e.g. suspended Store apps.
        let mut cloaked = 0u32;
        let read = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        );
        if read == 0 && cloaked != 0 {
            return None;
        }
        let mut process_id = 0u32;
        GetWindowThreadProcessId(hwnd, &mut process_id);
        if process_id == 0 || process_id == GetCurrentProcessId() {
            return None;
        }
        let mut buffer = [0u16; 512];
        let length = GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32);
        let title = String::from_utf16_lossy(&buffer[..usize::try_from(length).ok()?])
            .trim()
            .to_string();
        if title.is_empty() {
            return None;
        }
        Some(OpenWindow {
            handle: hwnd as usize,
            process_id,
            title,
            program: program_path(process_id),
        })
    }
}

pub(super) fn program_path(process_id: u32) -> Option<String> {
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: the handle is checked and closed once; `length` holds the buffer size.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length);
        CloseHandle(process);
        (ok != 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

/// Brings a window to the front, restoring it first if it is minimized. Returns false when that
/// window no longer exists; the handle and process ID are matched against the current list.
///
/// Windows can refuse the first request, for example after a click on a notification, so this looks
/// whether the window arrived and asks again for about half a second. It stops as soon as the user
/// goes to another window.
pub fn switch_to_window(handle: usize, process_id: u32) -> bool {
    let exists = list_open_windows()
        .iter()
        .any(|w| w.handle == handle && w.process_id == process_id);
    if !exists {
        return false;
    }
    let hwnd = handle as HWND;
    // SAFETY: a plain query.
    let before = unsafe { GetForegroundWindow() };
    let mut was_in_front = false;
    for attempt in 0..6 {
        // SAFETY: plain window-manager requests; an invalid handle only makes them fail.
        let front = unsafe { GetForegroundWindow() };
        #[cfg(debug_assertions)]
        super::notifications::test_log(&format!(
            "switch {attempt}: want {handle} front {}",
            front as usize
        ));
        if is_part_of(front, hwnd) {
            if was_in_front {
                break;
            }
            was_in_front = true;
        } else {
            let is_ours = front.is_null() || front == before || is_own_window(front);
            if attempt > 0 && !is_ours {
                break;
            }
            was_in_front = false;
            request_front(hwnd, front, attempt > 0);
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
    true
}

/// Asks Windows to show a window. With `is_retry`, also lifts it above the others, so it can be
/// seen even if it does not get the focus. Cannot hang on a program that stopped responding.
fn request_front(hwnd: HWND, front: HWND, is_retry: bool) {
    // SAFETY: plain window-manager requests; an invalid handle only makes them fail. Input is shared
    // only with DeskPilot's own window, and only for the request in between.
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindowAsync(hwnd, SW_RESTORE);
        }
        if !is_retry {
            if SetForegroundWindow(hwnd) == 0 {
                SwitchToThisWindow(hwnd, 1);
            }
            return;
        }
        let own = GetCurrentThreadId();
        let other = if is_own_window(front) {
            GetWindowThreadProcessId(front, std::ptr::null_mut())
        } else {
            0
        };
        let is_shared = other != 0 && other != own && AttachThreadInput(own, other, 1) != 0;
        // A window the user keeps on top is above the others already and must stay that way.
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST == 0 {
            for place in [HWND_TOPMOST, HWND_NOTOPMOST] {
                let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS;
                SetWindowPos(hwnd, place, 0, 0, 0, 0, flags);
            }
        }
        // Windows only lets the program with the newest input choose the window in front. An empty
        // mouse event counts as that; nothing moves and nothing is clicked.
        let nothing = INPUT {
            r#type: INPUT_MOUSE,
            ..Default::default()
        };
        SendInput(1, &nothing, size_of::<INPUT>() as i32);
        if SetForegroundWindow(hwnd) == 0 {
            SwitchToThisWindow(hwnd, 1);
        }
        if is_shared {
            AttachThreadInput(own, other, 0);
        }
    }
}

/// Whether `front` is the window itself or a dialog that belongs to it.
fn is_part_of(front: HWND, hwnd: HWND) -> bool {
    // SAFETY: a plain query; an invalid handle only answers null.
    !front.is_null() && (front == hwnd || unsafe { GetAncestor(front, GA_ROOTOWNER) } == hwnd)
}

fn is_own_window(hwnd: HWND) -> bool {
    let mut process_id = 0;
    // SAFETY: a plain query; `process_id` outlives the call.
    unsafe { GetWindowThreadProcessId(hwnd, &mut process_id) };
    process_id == std::process::id()
}

/// Brings DeskPilot's own window in front after a click on its notification. Windows counts that
/// click as one on the notification, not on DeskPilot, so it refuses a plain request and then gives
/// the focus back to the window that had it. Tries for about a second and returns whether it worked.
pub fn bring_to_front(handle: usize) -> bool {
    let hwnd = handle as HWND;
    let mut in_front = 0;
    for _ in 0..8 {
        // SAFETY: plain window-manager requests; an invalid handle only makes them fail. The two
        // threads share their input only for the request in between.
        unsafe {
            let front = GetForegroundWindow();
            if front == hwnd {
                in_front += 1;
                if in_front == 3 {
                    return true;
                }
            } else {
                in_front = 0;
                let own = GetCurrentThreadId();
                let other = GetWindowThreadProcessId(front, std::ptr::null_mut());
                let is_shared = other != 0 && AttachThreadInput(own, other, 1) != 0;
                // Above the others first, so it can be seen even if it does not get the focus.
                for place in [HWND_TOPMOST, HWND_NOTOPMOST] {
                    SetWindowPos(hwnd, place, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                }
                SetForegroundWindow(hwnd);
                if is_shared {
                    AttachThreadInput(own, other, 0);
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_only_titled_windows_of_other_programs() {
        for window in list_open_windows() {
            assert!(!window.title.is_empty());
            assert_ne!(window.process_id, std::process::id());
        }
    }

    #[test]
    fn refuses_a_window_that_does_not_exist() {
        assert!(!switch_to_window(0, 0));
        assert!(!switch_to_window(usize::MAX, 4));
    }
}
