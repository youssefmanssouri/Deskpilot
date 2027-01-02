//! Which program is in front, and whether anyone is using the PC. For "Screen time".
//!
//! Reads the program behind the front window and nothing else: no titles and no contents. Of the
//! keyboard and mouse it only learns when they were last used.

use super::app_windows::program_path;
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HWND, LPARAM};
use windows_sys::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
use windows_sys::Win32::System::Power::{
    CallNtPowerInformation, ES_DISPLAY_REQUIRED, SystemExecutionState,
};
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetForegroundWindow, GetWindowThreadProcessId,
};
use windows_sys::core::BOOL;

/// Without a key press or mouse move for this long, nobody is there.
const AWAY_AFTER_MS: u32 = 3 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FrontApp {
    pub program: String,
    /// For Microsoft Store apps.
    pub aumid: Option<String>,
}

/// The app in front. On the lock screen that is the lock screen itself, which is in no list.
pub fn app_in_front() -> Option<FrontApp> {
    // SAFETY: read-only queries; a window that closes in between only makes them fail.
    let (window, mut process_id) = unsafe {
        let window = GetForegroundWindow();
        let mut process_id = 0u32;
        GetWindowThreadProcessId(window, &mut process_id);
        (window, process_id)
    };
    let mut program = program_path(process_id)?;
    // Windows draws the frame of many Store apps. The app itself is inside it.
    if program
        .to_lowercase()
        .ends_with(r"\applicationframehost.exe")
    {
        process_id = process_inside(window, process_id)?;
        program = program_path(process_id)?;
    }
    Some(FrontApp {
        program,
        aumid: app_id_of(process_id),
    })
}

/// The app behind a process, when Windows allows reading it.
pub fn app_of_process(process_id: u32) -> Option<FrontApp> {
    Some(FrontApp {
        program: program_path(process_id)?,
        aumid: app_id_of(process_id),
    })
}

/// Process of the first window inside `window` that belongs to another program.
fn process_inside(window: HWND, frame: u32) -> Option<u32> {
    unsafe extern "system" fn look(hwnd: HWND, found: LPARAM) -> BOOL {
        // SAFETY: `found` is the pair below, which outlives the call on this thread.
        let found = unsafe { &mut *(found as *mut (u32, u32)) };
        let mut process_id = 0u32;
        // SAFETY: a read-only query with a valid out-pointer.
        unsafe { GetWindowThreadProcessId(hwnd, &mut process_id) };
        if process_id != 0 && process_id != found.0 {
            found.1 = process_id;
            return 0;
        }
        1
    }
    let mut found = (frame, 0u32);
    // SAFETY: the callback matches WNDENUMPROC and `found` lives until the call returns.
    unsafe { EnumChildWindows(window, Some(look), &raw mut found as LPARAM) };
    (found.1 != 0).then_some(found.1)
}

fn app_id_of(process_id: u32) -> Option<String> {
    let mut buffer = [0u16; 256];
    let mut length = buffer.len() as u32;
    // SAFETY: the handle is checked and closed once; `length` holds the buffer size.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id);
        if process.is_null() {
            return None;
        }
        let result = GetApplicationUserModelId(process, &mut length, buffer.as_mut_ptr());
        CloseHandle(process);
        if result != ERROR_SUCCESS {
            return None;
        }
    }
    let end = buffer.iter().position(|c| *c == 0)?;
    Some(String::from_utf16_lossy(&buffer[..end]))
}

/// True when nobody touched the PC for a while and nothing, such as a film, keeps the screen on.
pub fn is_user_away() -> bool {
    let mut last = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: the struct has its size set and lives through the call.
    let idle_ms = unsafe {
        if GetLastInputInfo(&mut last) == 0 {
            return false;
        }
        GetTickCount().wrapping_sub(last.dwTime)
    };
    idle_ms > AWAY_AFTER_MS && !is_screen_kept_on()
}

fn is_screen_kept_on() -> bool {
    let mut state = 0u32;
    // SAFETY: this question has no input and answers with one u32.
    let result = unsafe {
        CallNtPowerInformation(
            SystemExecutionState,
            std::ptr::null(),
            0,
            (&raw mut state).cast(),
            size_of::<u32>() as u32,
        )
    };
    result == 0 && state & ES_DISPLAY_REQUIRED != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_without_a_user_too() {
        if let Some(front) = app_in_front() {
            // Not always an .exe: a screen saver, for example, is an .scr.
            let path = std::path::Path::new(&front.program);
            assert!(path.is_absolute(), "{front:?}");
        }
        let _ = is_user_away();
        assert_eq!(app_id_of(std::process::id()), None);
    }
}
