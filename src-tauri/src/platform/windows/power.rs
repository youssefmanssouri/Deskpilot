//! Runs the PC commands of the quick launcher. Apps are never forced to close, so Windows still
//! lets the user save their work.

use super::clipboard::press_keys;
use super::com::on_com_thread;
use crate::core::pc_commands::PcCommand;
use crate::error::DomainError;
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_SUCCESS, GetLastError, HANDLE, HWND, LUID,
};
use windows_sys::Win32::Security::{
    AdjustTokenPrivileges, LUID_AND_ATTRIBUTES, LookupPrivilegeValueW, SE_PRIVILEGE_ENABLED,
    SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows_sys::Win32::System::Power::{
    GetPwrCapabilities, SYSTEM_POWER_CAPABILITIES, SetSuspendState,
};
use windows_sys::Win32::System::Shutdown::{
    EWX_HYBRID_SHUTDOWN, EWX_LOGOFF, EWX_POWEROFF, EWX_REBOOT, EXIT_WINDOWS_FLAGS, ExitWindowsEx,
    LockWorkStation, SHTDN_REASON_FLAG_PLANNED,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_VOLUME_MUTE;
use windows_sys::Win32::UI::Shell::{
    SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHEmptyRecycleBinW, SHQUERYRBINFO, SHQueryRecycleBinW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SC_MONITORPOWER, WM_SYSCOMMAND};

/// Time for the Enter key to come up again, which would wake the PC at once.
const KEY_RELEASE_TIME: Duration = Duration::from_millis(700);

/// Runs a command. `window` is one of DeskPilot's windows.
pub fn run_pc_command(command: PcCommand, window: usize) -> Result<(), DomainError> {
    let done = match command {
        // SAFETY: takes no arguments.
        PcCommand::Lock => unsafe { LockWorkStation() != 0 },
        PcCommand::Sleep => return sleep(window),
        PcCommand::Restart => exit_windows(EWX_REBOOT),
        PcCommand::ShutDown => exit_windows(EWX_POWEROFF | EWX_HYBRID_SHUTDOWN),
        PcCommand::SignOut => exit_windows(EWX_LOGOFF),
        PcCommand::Mute => press_keys(&[(VK_VOLUME_MUTE, false), (VK_VOLUME_MUTE, true)]),
        PcCommand::EmptyRecycleBin => return empty_recycle_bin(),
    };
    if done {
        Ok(())
    } else {
        Err(DomainError::OperationFailed(
            "Windows didn't allow this.".to_string(),
        ))
    }
}

fn exit_windows(how: EXIT_WINDOWS_FLAGS) -> bool {
    // Signing out needs no permission; the others do.
    // SAFETY: plain request. Without a FORCE flag, apps can still ask to save.
    (how == EWX_LOGOFF || enable_shutdown_permission())
        && unsafe { ExitWindowsEx(how, SHTDN_REASON_FLAG_PLANNED) } != 0
}

/// Windows gives every user the right to shut down, but a program has to switch it on.
fn enable_shutdown_permission() -> bool {
    // SAFETY: the token is opened and closed here once, and the structure is initialized with
    // the ID Windows returned.
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return false;
        }
        let mut id = LUID::default();
        let enabled = LookupPrivilegeValueW(std::ptr::null(), SE_SHUTDOWN_NAME, &mut id) != 0 && {
            let wanted = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: id,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            let ok = AdjustTokenPrivileges(
                token,
                0,
                &wanted,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            ) != 0;
            // It also "succeeds" when the user does not have the right.
            ok && GetLastError() == ERROR_SUCCESS
        };
        CloseHandle(token);
        enabled
    }
}

/// Goes to sleep a moment later, so this returns before the PC stops.
fn sleep(window: usize) -> Result<(), DomainError> {
    let mut power = SYSTEM_POWER_CAPABILITIES::default();
    // SAFETY: `power` is a valid structure to fill.
    let known = unsafe { GetPwrCapabilities(&mut power) };
    let classic = known && (power.SystemS1 || power.SystemS2 || power.SystemS3);
    // Newer laptops have no classic sleep: they sleep when the screen turns off.
    let modern = known && power.AoAc;
    if !classic && !modern {
        return Err(DomainError::Unavailable("This PC can't sleep.".to_string()));
    }
    std::thread::spawn(move || {
        std::thread::sleep(KEY_RELEASE_TIME);
        // SAFETY: plain requests. The message goes to DeskPilot's own window, where Windows'
        // default handling turns the screen off (2 = off).
        unsafe {
            if classic {
                enable_shutdown_permission();
                SetSuspendState(false, false, false);
            } else {
                PostMessageW(window as HWND, WM_SYSCOMMAND, SC_MONITORPOWER as usize, 2);
            }
        }
    });
    Ok(())
}

fn empty_recycle_bin() -> Result<(), DomainError> {
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: `info` has its size set; no path means every drive.
    let known = unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) } >= 0;
    let items = info.i64NumItems;
    if known && items == 0 {
        return Err(DomainError::NotFound(
            "The recycle bin is already empty.".to_string(),
        ));
    }
    on_com_thread("deskpilot-recycle-bin", || {
        // SAFETY: no window and no path are allowed. The user confirmed in DeskPilot.
        let result = unsafe {
            SHEmptyRecycleBinW(
                std::ptr::null_mut(),
                std::ptr::null(),
                SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI,
            )
        };
        if result >= 0 {
            Ok(())
        } else {
            Err(format!("{result:#010x}"))
        }
    })
    .map_err(|_| DomainError::OperationFailed("The recycle bin couldn't be emptied.".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The commands themselves would stop the test machine, but the permission they need can
    /// be asked for.
    #[test]
    fn windows_grants_the_shutdown_permission() {
        assert!(enable_shutdown_permission());
    }
}
