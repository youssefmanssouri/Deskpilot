//! How much each process works, who uses the sound, and asking an app to close. Reads counters
//! only, never what a program does. An app is asked the same way as with its own X button, so it
//! can still ask the user to save. Nothing is ever forced to end.

use super::app_windows::OpenWindow;
use super::com::on_com_thread;
use super::process_provider::WindowsProcessProvider;
use crate::core::app_work::{Counters, ProcessWork};
use crate::core::battery_use::Charge;
use std::collections::HashSet;
use windows::Win32::Media::Audio::{
    AudioSessionStateActive, DEVICE_STATE_ACTIVE, IAudioSessionControl2, IAudioSessionManager2,
    IMMDeviceEnumerator, MMDeviceEnumerator, eAll,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows::core::Interface;
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
};
use windows_sys::Win32::System::Power::{
    CallNtPowerInformation, SYSTEM_BATTERY_STATE, SystemBatteryState,
};
use windows_sys::Win32::System::Threading::{
    GetProcessIoCounters, GetProcessTimes, IO_COUNTERS, OpenProcess,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GWL_STYLE, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic, PostMessageW,
    WM_CLOSE, WS_CAPTION,
};

/// Every process with what it did so far. Empty when Windows refuses.
pub fn process_work() -> Vec<ProcessWork> {
    let mut all = Vec::new();
    let listed = WindowsProcessProvider::enumerate_snapshot_entries(|process| {
        all.push(ProcessWork {
            process_id: process.pid,
            parent_id: process.parent_pid,
            name: process.name.to_lowercase(),
            counters: counters_of(process.pid),
        });
        Ok(())
    });
    if listed.is_err() {
        all.clear();
    }
    all
}

fn counters_of(process_id: u32) -> Option<Counters> {
    let ticks = |t: FILETIME| u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime);
    let [mut started, mut ended, mut kernel, mut user] = [FILETIME::default(); 4];
    let mut io = IO_COUNTERS::default();
    // SAFETY: the handle is checked and closed once; all outputs are valid structures.
    let is_read = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id);
        if process.is_null() {
            return None;
        }
        let is_read = GetProcessTimes(
            process,
            &mut started,
            &mut ended,
            &mut kernel,
            &mut user,
        ) != 0
            && GetProcessIoCounters(process, &mut io) != 0;
        CloseHandle(process);
        is_read
    };
    is_read.then(|| Counters {
        started: ticks(started),
        cpu: ticks(kernel) + ticks(user),
        bytes: io
            .ReadTransferCount
            .wrapping_add(io.WriteTransferCount)
            .wrapping_add(io.OtherTransferCount),
    })
}

/// Processes that play or record sound now, such as music, a video or a call. `None` when Windows
/// doesn't say.
pub fn processes_with_sound() -> Option<HashSet<u32>> {
    on_com_thread("deskpilot-sound", || {
        let find = || -> windows::core::Result<HashSet<u32>> {
            let mut found = HashSet::new();
            // SAFETY: documented COM calls on a thread with COM initialized; the interfaces are
            // released when they go out of scope.
            unsafe {
                let devices: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let devices = devices.EnumAudioEndpoints(eAll, DEVICE_STATE_ACTIVE)?;
                for i in 0..devices.GetCount()? {
                    let manager: IAudioSessionManager2 =
                        devices.Item(i)?.Activate(CLSCTX_ALL, None)?;
                    let sessions = manager.GetSessionEnumerator()?;
                    for j in 0..sessions.GetCount()? {
                        let session = sessions.GetSession(j)?;
                        if session.GetState()? == AudioSessionStateActive {
                            let session: IAudioSessionControl2 = session.cast()?;
                            found.insert(session.GetProcessId()?);
                        }
                    }
                }
            }
            Ok(found)
        };
        find().map_err(|e| format!("{:#010x}", e.code().0))
    })
    .ok()
}

/// True for a window without a frame that covers its whole screen, such as a game.
pub fn is_full_screen(window: &OpenWindow) -> bool {
    let hwnd = window.handle as HWND;
    let mut area = RECT::default();
    let mut screen = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: read-only queries with valid outputs; a window that closes only makes them fail.
    let is_read = unsafe {
        IsIconic(hwnd) == 0
            && GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_CAPTION != WS_CAPTION
            && GetWindowRect(hwnd, &mut area) != 0
            && GetMonitorInfoW(
                MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST),
                &mut screen,
            ) != 0
    };
    let whole = screen.rcMonitor;
    is_read
        && area.left <= whole.left
        && area.top <= whole.top
        && area.right >= whole.right
        && area.bottom >= whole.bottom
}

/// Asks a window to close, like its X button. False when it is gone, when Windows doesn't allow
/// it, or while it shows a question of its own.
pub fn ask_to_close(window: &OpenWindow) -> bool {
    let hwnd = window.handle as HWND;
    let mut process_id = 0;
    // SAFETY: plain window requests; the process is compared, so a new window that got the same
    // number is left alone.
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut process_id);
        process_id == window.process_id
            && IsWindowEnabled(hwnd) != 0
            && PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0
    }
}

/// Energy in the battery while the PC runs on it. `None` when it is plugged in or has none.
pub fn battery_charge() -> Option<Charge> {
    let mut state = SYSTEM_BATTERY_STATE::default();
    // SAFETY: this question has no input and answers with this structure.
    let result = unsafe {
        CallNtPowerInformation(
            SystemBatteryState,
            std::ptr::null(),
            0,
            (&raw mut state).cast(),
            size_of::<SYSTEM_BATTERY_STATE>() as u32,
        )
    };
    let is_used = result == 0 && state.BatteryPresent && !state.AcOnLine && state.MaxCapacity > 0;
    is_used.then_some(Charge {
        left: state.RemainingCapacity,
        full: state.MaxCapacity,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::list_open_windows;

    #[test]
    fn reads_the_work_of_this_process() {
        let own = std::process::id();
        let all = process_work();
        let me = all.iter().find(|p| p.process_id == own).unwrap();
        let counters = me.counters.unwrap();
        assert!(counters.started > 0);
        assert!(me.name.ends_with(".exe"), "{}", me.name);
    }

    #[test]
    fn answers_without_a_screen_sound_or_battery_too() {
        println!("Sound: {:?}", processes_with_sound());
        println!("Battery: {:?}", battery_charge());
        for window in list_open_windows() {
            println!("{}: {}", window.title, is_full_screen(&window));
        }
        let gone = OpenWindow {
            handle: 4,
            process_id: 4,
            title: String::new(),
            program: None,
        };
        assert!(!ask_to_close(&gone));
        assert!(!is_full_screen(&gone));
    }
}
