//! Opening files, folders and Settings pages with the Windows shell, and starting a program
//! as administrator.
//!
//! Every function takes a value the backend has already checked: a path from the file index, an
//! address from the fixed Settings list, or a validated launch target. Nothing here accepts text
//! from the UI, and no command interpreter is involved.

use std::path::{Path, PathBuf};
use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::Threading::GetProcessId;
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    AssocIsDangerous, FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music,
    FOLDERID_Pictures, FOLDERID_Videos, FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST,
    FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
    ILFree, KF_FLAG_DEFAULT, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
    SHELLEXECUTEINFOW, SHGetKnownFolderPath, SHOpenFolderAndSelectItems, SHParseDisplayName,
    SIGDN_FILESYSPATH, ShellExecuteExW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{GUID, HRESULT, HSTRING, PCWSTR, w};

use super::com::{on_com_thread, take_pwstr};
use crate::core::file_search::{SearchRoot, has_safe_extension};
use crate::core::{LaunchResult, ValidatedLaunchTarget};
use crate::error::DomainError;

/// The user's personal folders, wherever Windows says they are (they may be in OneDrive).
pub fn personal_folders() -> Vec<SearchRoot> {
    let folders: [(&str, GUID); 6] = [
        ("Desktop", FOLDERID_Desktop),
        ("Documents", FOLDERID_Documents),
        ("Downloads", FOLDERID_Downloads),
        ("Pictures", FOLDERID_Pictures),
        ("Music", FOLDERID_Music),
        ("Videos", FOLDERID_Videos),
    ];
    folders
        .iter()
        .filter_map(|(label, id)| {
            // SAFETY: `id` is a valid GUID; the returned string is copied and freed.
            let path = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) }.ok()?;
            Some(SearchRoot {
                label: (*label).to_string(),
                path: PathBuf::from(take_pwstr(path)?),
            })
        })
        .collect()
}

/// True when opening the file cannot run code, by DeskPilot's list and by Windows' own.
pub fn is_safe_to_open(path: &Path) -> bool {
    if !has_safe_extension(path) {
        return false;
    }
    let Some(ext) = path.extension() else {
        return true;
    };
    let dotted = HSTRING::from(format!(".{}", ext.to_string_lossy()));
    // SAFETY: `dotted` is a valid NUL-terminated string for the duration of the call.
    !unsafe { AssocIsDangerous(&dotted) }.as_bool()
}

/// Opens a folder in File Explorer, or a file with its default app.
pub fn open_path(path: &Path) -> Result<(), DomainError> {
    if !path.is_dir() && !is_safe_to_open(path) {
        return Err(DomainError::PermissionDenied(
            "DeskPilot doesn't open programs or scripts from search. Show it in its folder instead."
                .to_string(),
        ));
    }
    shell_open(HSTRING::from(path.as_os_str()))
}

/// Opens a Settings page. `uri` comes from the fixed list in `core::windows_settings`.
pub fn open_settings_page(uri: &'static str) -> Result<(), DomainError> {
    shell_open(HSTRING::from(uri))
}

/// Opens a page in the default browser. `url` is built in `core::updates`, never by the UI.
pub fn open_web_page(url: &str) -> Result<(), DomainError> {
    shell_open(HSTRING::from(url))
}

fn shell_open(target: HSTRING) -> Result<(), DomainError> {
    on_com_thread("deskpilot-shell-open", move || {
        let mut info = execute_info(w!("open"), &target);
        // SAFETY: `info` is fully initialized and `target` outlives the call.
        unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("{:#010x}", e.code().0))
    })
    .map_err(|_| {
        DomainError::OperationFailed(
            "Windows couldn't open this. There may be no app for this type of file.".to_string(),
        )
    })
}

/// Opens the item's folder in File Explorer with the item selected.
pub fn show_in_folder(path: &Path) -> Result<(), DomainError> {
    let target = HSTRING::from(path.as_os_str());
    on_com_thread("deskpilot-show-in-folder", move || {
        let mut item: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: `item` receives a shell allocation that is freed exactly once below. With no
        // child items, the call selects `item` itself in its parent folder.
        unsafe {
            SHParseDisplayName(&target, None, &mut item, 0, None)
                .and_then(|()| {
                    let shown = SHOpenFolderAndSelectItems(item, None, 0);
                    ILFree(Some(item));
                    shown
                })
                .map_err(|e| format!("{:#010x}", e.code().0))
        }
    })
    .map_err(|_| {
        DomainError::OperationFailed("Windows couldn't show this item in its folder.".to_string())
    })
}

/// Lets the user pick a folder in Windows' own dialog. `None` when they cancel.
pub fn pick_folder(window: usize) -> Result<Option<PathBuf>, DomainError> {
    on_com_thread("deskpilot-pick-folder", move || {
        // SAFETY: documented COM calls on a thread with COM initialized. `window` is DeskPilot's
        // own window; the dialog runs its own message loop until it closes.
        let picked = unsafe {
            CoCreateInstance::<_, IFileOpenDialog>(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                .and_then(|dialog| {
                    dialog.SetOptions(
                        dialog.GetOptions()?
                            | FOS_PICKFOLDERS
                            | FOS_FORCEFILESYSTEM
                            | FOS_PATHMUSTEXIST,
                    )?;
                    dialog.Show(Some(HWND(window as *mut _)))?;
                    dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)
                })
        };
        match picked {
            Ok(path) => Ok(take_pwstr(path).map(PathBuf::from)),
            Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(None),
            Err(e) => Err(format!("{:#010x}", e.code().0)),
        }
    })
    .map_err(|_| {
        DomainError::OperationFailed("Windows couldn't show the folder dialog.".to_string())
    })
}

/// Lets the user pick files in Windows' own dialog. `None` when they cancel.
pub fn pick_files(window: usize) -> Result<Option<Vec<PathBuf>>, DomainError> {
    on_com_thread("deskpilot-pick-files", move || {
        // SAFETY: documented COM calls on a thread with COM initialized, as in `pick_folder`.
        let picked = unsafe {
            CoCreateInstance::<_, IFileOpenDialog>(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                .and_then(|dialog| {
                    dialog.SetOptions(
                        dialog.GetOptions()?
                            | FOS_ALLOWMULTISELECT
                            | FOS_FORCEFILESYSTEM
                            | FOS_FILEMUSTEXIST,
                    )?;
                    dialog.Show(Some(HWND(window as *mut _)))?;
                    let items = dialog.GetResults()?;
                    (0..items.GetCount()?)
                        .map(|i| items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH))
                        .collect::<windows::core::Result<Vec<_>>>()
                })
        };
        match picked {
            Ok(paths) => Ok(Some(
                paths
                    .into_iter()
                    .filter_map(take_pwstr)
                    .map(PathBuf::from)
                    .collect(),
            )),
            Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(None),
            Err(e) => Err(format!("{:#010x}", e.code().0)),
        }
    })
    .map_err(|_| DomainError::OperationFailed("Windows couldn't show the file dialog.".to_string()))
}

/// Starts a validated program as administrator. Windows itself asks the user for permission.
pub fn run_as_administrator(target: &ValidatedLaunchTarget) -> Result<LaunchResult, DomainError> {
    let process_id = execute(
        "runas",
        &target.executable_path,
        target.arguments.as_deref(),
        target.working_directory.as_deref(),
    )?
    .map_err(|code| {
        DomainError::OperationFailed(if code == HRESULT::from_win32(ERROR_CANCELLED.0) {
            "Administrator permission was not given, so the app was not started.".to_string()
        } else {
            "Windows couldn't start this app as administrator.".to_string()
        })
    })?;
    Ok(LaunchResult {
        application_id: target.application_id.clone(),
        process_id,
    })
}

/// Starts an uninstaller (see `core::installed_apps`). Windows asks for permission if it needs
/// administrator rights. Its folder is not used as the working folder: it couldn't be removed.
pub(super) fn start_program(program: &Path, arguments: Option<&str>) -> Result<u32, DomainError> {
    execute("open", program, arguments, None)?.map_err(|code| {
        DomainError::OperationFailed(if code == HRESULT::from_win32(ERROR_CANCELLED.0) {
            "Permission was not given, so nothing was uninstalled.".to_string()
        } else {
            "Windows couldn't open this app's uninstaller.".to_string()
        })
    })
}

/// Starts a program and returns its process ID, or 0 when Windows doesn't tell.
fn execute(
    verb: &'static str,
    program: &Path,
    arguments: Option<&str>,
    folder: Option<&Path>,
) -> Result<Result<u32, HRESULT>, DomainError> {
    let verb = HSTRING::from(verb);
    let program = HSTRING::from(program.as_os_str());
    let arguments = arguments.map(HSTRING::from);
    let folder = folder.map(|d| HSTRING::from(d.as_os_str()));
    on_com_thread("deskpilot-start-program", move || {
        let mut info = execute_info(PCWSTR(verb.as_ptr()), &program);
        info.fMask |= SEE_MASK_NOCLOSEPROCESS;
        info.lpParameters = arguments
            .as_ref()
            .map_or(PCWSTR::null(), |a| PCWSTR(a.as_ptr()));
        info.lpDirectory = folder
            .as_ref()
            .map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr()));
        // SAFETY: `info` is fully initialized and every string outlives the call. The returned
        // process handle, if any, is closed exactly once.
        unsafe {
            if let Err(e) = ShellExecuteExW(&mut info) {
                return Ok(Err(e.code()));
            }
            if info.hProcess.is_invalid() {
                return Ok(Ok(0));
            }
            let id = GetProcessId(info.hProcess);
            let _ = CloseHandle(info.hProcess);
            Ok(Ok(id))
        }
    })
    .map_err(DomainError::OperationFailed)
}

fn execute_info(verb: PCWSTR, file: &HSTRING) -> SHELLEXECUTEINFOW {
    SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        // NOASYNC: the calling thread ends right after the call. NO_UI: DeskPilot shows errors.
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: verb,
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_reports_the_personal_folders() {
        let folders = personal_folders();
        assert!(folders.iter().any(|f| f.label == "Documents"));
        assert!(folders.iter().all(|f| f.path.is_absolute()));
    }

    #[test]
    fn programs_are_never_opened() {
        for name in [r"C:\a\setup.exe", r"C:\a\run.cmd", r"C:\a\link.lnk"] {
            assert!(!is_safe_to_open(Path::new(name)));
            assert!(matches!(
                open_path(Path::new(name)),
                Err(DomainError::PermissionDenied(_))
            ));
        }
        for name in [r"C:\a\notes.txt", r"C:\a\photo.png", r"C:\a\report.pdf"] {
            assert!(is_safe_to_open(Path::new(name)), "{name}");
        }
    }
}
