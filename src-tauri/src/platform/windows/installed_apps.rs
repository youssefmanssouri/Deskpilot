//! Reads how big installed apps are and how they are removed, and starts their uninstallers.

use crate::core::installed_apps::{InstalledEntry, Uninstaller};
use crate::core::shell_link::expand_environment;
use crate::error::DomainError;
use crate::models::DiscoverySource;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::Packaging::Appx::{
    GetPackagePathByFullName, GetPackagesByPackageFamily,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
use winreg::RegKey;
use winreg::enums::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
};

const MAX_ENTRIES: usize = 5000;
/// Files in one app folder. A bigger one is left unknown instead of keeping the disk busy.
const MAX_FILES: usize = 300_000;
const CHECK_EVERY: Duration = Duration::from_millis(500);
/// Nobody needs this long for an uninstaller; a bound, so the watching always ends.
const LONGEST_UNINSTALL: Duration = Duration::from_secs(60 * 60);

/// Everything in the Uninstall registry keys that has a name.
pub fn read_installed_entries() -> Vec<InstalledEntry> {
    const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    let places = [
        (
            HKEY_LOCAL_MACHINE,
            KEY_READ | KEY_WOW64_64KEY,
            DiscoverySource::RegistryHklm64,
        ),
        (
            HKEY_LOCAL_MACHINE,
            KEY_READ | KEY_WOW64_32KEY,
            DiscoverySource::RegistryHklm32,
        ),
        (HKEY_CURRENT_USER, KEY_READ, DiscoverySource::RegistryHkcu),
    ];
    let mut entries = Vec::new();
    for (root, access, source) in places {
        let Ok(list) = RegKey::predef(root).open_subkey_with_flags(UNINSTALL, access) else {
            continue;
        };
        entries.extend(
            list.enum_keys()
                .filter_map(Result::ok)
                .take(MAX_ENTRIES)
                .filter_map(|name| {
                    let key = list.open_subkey_with_flags(&name, access).ok()?;
                    read_entry(name, &key, source.clone())
                }),
        );
    }
    entries
}

fn read_entry(key_name: String, key: &RegKey, source: DiscoverySource) -> Option<InstalledEntry> {
    let text = |name: &str| {
        key.get_value::<String, _>(name)
            .ok()
            .and_then(super::WindowsApplicationScanner::sanitize_registry_string)
    };
    let is_on = |name: &str| key.get_value::<u32, _>(name).is_ok_and(|v| v == 1);
    let may_remove = !is_on("NoRemove");
    Some(InstalledEntry {
        display_name: text("DisplayName")?,
        publisher: text("Publisher"),
        version: text("DisplayVersion"),
        install_location: text("InstallLocation"),
        size_bytes: key
            .get_value::<u32, _>("EstimatedSize")
            .ok()
            .filter(|kilobytes| *kilobytes > 0)
            .map(|kilobytes| u64::from(kilobytes) * 1024),
        uninstall_command: text("UninstallString")
            .filter(|_| may_remove)
            .and_then(|raw| expand_environment(&raw, |name| std::env::var(name).ok())),
        is_msi: may_remove && is_on("WindowsInstaller"),
        key_name,
        source,
    })
}

/// Size of all files in a folder, or `None` when it can't be read or takes too long. Links are
/// not followed, and no file is opened.
pub fn folder_size(folder: &Path, deadline: Instant) -> Option<u64> {
    let mut waiting = vec![folder.to_path_buf()];
    let mut total = 0u64;
    let mut files = 0usize;
    while let Some(current) = waiting.pop() {
        let Ok(items) = std::fs::read_dir(&current) else {
            // A part that only Windows may read. The first folder must be readable.
            if current == folder {
                return None;
            }
            continue;
        };
        for item in items.filter_map(Result::ok) {
            let Ok(kind) = item.file_type() else { continue };
            if kind.is_dir() {
                waiting.push(item.path());
            } else if kind.is_file() {
                total += item.metadata().map_or(0, |m| m.len());
                files += 1;
            }
        }
        if files > MAX_FILES || Instant::now() > deadline {
            return None;
        }
    }
    (total > 0).then_some(total)
}

/// Folder of a Microsoft Store app, from its AppUserModelID.
pub fn package_folder(aumid: &str) -> Option<PathBuf> {
    let family: Vec<u16> = aumid
        .split('!')
        .next()?
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let (mut count, mut length) = (0u32, 0u32);
    // SAFETY: the first call only asks for the sizes. The second gets buffers of these sizes;
    // the names it returns point into `text`, which outlives their use below.
    unsafe {
        GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut length,
            std::ptr::null_mut(),
        );
        if count == 0 || length == 0 {
            return None;
        }
        let mut names = vec![std::ptr::null_mut(); count as usize];
        let mut text = vec![0u16; length as usize];
        if GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            names.as_mut_ptr(),
            &mut length,
            text.as_mut_ptr(),
        ) != ERROR_SUCCESS
        {
            return None;
        }
        let mut path = [0u16; 1024];
        let mut path_length = path.len() as u32;
        let name = names.first().copied().filter(|n| !n.is_null())?;
        if GetPackagePathByFullName(name, &mut path_length, path.as_mut_ptr()) != ERROR_SUCCESS {
            return None;
        }
        let end = path.iter().position(|c| *c == 0)?;
        Some(PathBuf::from(String::from_utf16_lossy(&path[..end])))
    }
}

/// True for a folder that is part of Windows itself.
pub fn is_in_windows_folder(path: &Path) -> bool {
    std::env::var_os("SystemRoot").is_some_and(|root| {
        path.to_string_lossy()
            .to_lowercase()
            .starts_with(&format!(r"{}\", root.to_string_lossy().to_lowercase()))
    })
}

fn windows_installer() -> Option<PathBuf> {
    let mut buffer = [0u16; 300];
    // SAFETY: the buffer and its length match.
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) };
    let folder = buffer
        .get(..length as usize)
        .filter(|name| !name.is_empty())?;
    Some(PathBuf::from(String::from_utf16_lossy(folder)).join("msiexec.exe"))
}

/// An uninstaller that is open. Closing it or finishing it is up to the user.
pub struct OpenUninstaller {
    process_id: u32,
}

/// Opens the app's own uninstaller with its normal windows. Never adds a "silent" option.
pub fn start_uninstaller(uninstaller: Uninstaller) -> Result<OpenUninstaller, DomainError> {
    let (program, arguments) = match uninstaller {
        Uninstaller::Msi(code) => (
            windows_installer().ok_or_else(|| {
                DomainError::OperationFailed("Windows Installer was not found.".to_string())
            })?,
            Some(format!("/x {code}")),
        ),
        Uninstaller::Program { path, arguments } => (path, arguments),
    };
    super::shell_open::start_program(&program, arguments.as_deref())
        .map(|process_id| OpenUninstaller { process_id })
}

impl OpenUninstaller {
    /// Waits until the app is gone, or the uninstaller and everything it started have ended.
    /// Returns whether the app is gone.
    pub fn wait(self, is_removed: impl Fn() -> bool) -> bool {
        let started = Instant::now();
        // Many uninstallers start a copy of themselves and end, so the copy counts too.
        let mut family = HashSet::from([self.process_id]);
        while started.elapsed() < LONGEST_UNINSTALL {
            std::thread::sleep(CHECK_EVERY);
            if is_removed() {
                return true;
            }
            if !is_family_running(&mut family) {
                // What was written last may take a moment to show up.
                std::thread::sleep(CHECK_EVERY * 2);
                return is_removed();
            }
        }
        false
    }
}

/// Adds the processes started by the family to it. False when none of them runs any more.
fn is_family_running(family: &mut HashSet<u32>) -> bool {
    let mut running = Vec::new();
    // SAFETY: the snapshot handle is checked and closed once; the entry has its size set.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return true;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            running.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    loop {
        let before = family.len();
        for (process, parent) in &running {
            if *process != 0 && family.contains(parent) {
                family.insert(*process);
            }
        }
        if family.len() == before {
            break;
        }
    }
    running
        .iter()
        .any(|(process, _)| *process != 0 && family.contains(process))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::installed_apps::uninstaller_of;

    #[test]
    fn reads_what_windows_lists() {
        let entries = read_installed_entries();
        assert!(!entries.is_empty());
        assert!(entries.iter().all(|e| !e.display_name.is_empty()));
        assert!(entries.iter().any(|e| e.size_bytes.is_some()));
        assert!(
            entries
                .iter()
                .any(|e| uninstaller_of(e, &|p| p.is_file()).is_some())
        );
    }

    #[test]
    fn adds_up_the_files_of_a_folder() {
        let folder = std::env::temp_dir().join(format!("deskpilot-size-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("inner")).unwrap();
        std::fs::write(folder.join("a"), [0; 1000]).unwrap();
        std::fs::write(folder.join(r"inner\b"), [0; 234]).unwrap();
        let soon = Instant::now() + Duration::from_secs(20);
        assert_eq!(folder_size(&folder, soon), Some(1234));
        assert_eq!(folder_size(&folder.join("missing"), soon), None);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn finds_windows_installer() {
        assert!(windows_installer().is_some_and(|p| p.is_file()));
    }

    #[test]
    fn an_unknown_package_has_no_folder() {
        assert_eq!(package_folder("DeskPilot.Nothing_0000000000000!App"), None);
    }

    #[test]
    fn waits_for_what_the_program_started() {
        // The first process ends at once; the one it started runs a little longer.
        let mut first = std::process::Command::new("cmd.exe")
            .args(["/c", "start", "/b", "ping", "-n", "4", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let started = Instant::now();
        let open = OpenUninstaller {
            process_id: first.id(),
        };
        assert!(!open.wait(|| false));
        assert!(started.elapsed() > Duration::from_secs(2));
        assert!(started.elapsed() < Duration::from_secs(60));
        first.wait().unwrap();
    }

    #[test]
    fn stops_waiting_as_soon_as_the_app_is_gone() {
        let open = OpenUninstaller {
            process_id: std::process::id(),
        };
        assert!(open.wait(|| true));
    }
}
