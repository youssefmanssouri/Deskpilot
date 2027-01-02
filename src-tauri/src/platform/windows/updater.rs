//! Windows side of in-app updates: HTTPS through WinHTTP, and starting Windows Installer.
//!
//! WinHTTP is part of Windows, so certificates and proxy settings are the system's own and no
//! HTTP library is added. Redirects from HTTPS to HTTP are refused by WinHTTP's default policy.

use crate::core::settings::normalize_windows_path;
use crate::core::updates::{AvailableUpdate, UPDATE_HOST, download_failed};
use crate::error::DomainError;
use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Networking::WinHttp::{
    INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
    WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE, WinHttpCloseHandle, WinHttpConnect,
    WinHttpOpen, WinHttpOpenRequest, WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse,
    WinHttpSendRequest, WinHttpSetTimeouts,
};
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
use winreg::RegKey;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};

/// Sent with each request. It names the app only: no version, device or user details.
const USER_AGENT: &str = "DeskPilot";
const INSTALL_KEY: &str = r"Software\deskpilot\deskpilot";

struct Handle(*mut c_void);

impl Handle {
    fn new(raw: *mut c_void) -> Option<Self> {
        (!raw.is_null()).then_some(Self(raw))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle came from WinHTTP and is closed exactly once.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// An answered request. Fields drop in order: the request closes first, then the connection and
/// the session.
struct Answer {
    request: Handle,
    _connection: Handle,
    _session: Handle,
    status: u32,
}

/// Sends a GET, or a POST when there is a JSON body, to `https://{host}{path}`.
fn send(host: &str, path: &str, json: Option<&str>) -> Result<Answer, DomainError> {
    let verb = if json.is_some() { "POST" } else { "GET" };
    let (agent, host, verb, object) = (wide(USER_AGENT), wide(host), wide(verb), wide(path));
    let headers: Vec<u16> = json.map_or(Vec::new(), |_| {
        "Content-Type: application/json\r\n"
            .encode_utf16()
            .collect()
    });
    let body = json.unwrap_or_default().as_bytes();
    // SAFETY: every string is NUL-terminated and outlives the call it is passed to; every handle is
    // checked for null, and closed by `Handle` in reverse order of creation.
    let (request, connection, session) = unsafe {
        let session = Handle::new(WinHttpOpen(
            agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        ))
        .ok_or_else(download_failed)?;
        WinHttpSetTimeouts(session.0, 10_000, 10_000, 15_000, 30_000);
        let connection = Handle::new(WinHttpConnect(
            session.0,
            host.as_ptr(),
            INTERNET_DEFAULT_HTTPS_PORT,
            0,
        ))
        .ok_or_else(download_failed)?;
        let request = Handle::new(WinHttpOpenRequest(
            connection.0,
            verb.as_ptr(),
            object.as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ))
        .ok_or_else(download_failed)?;
        (request, connection, session)
    };
    let handle = request.0;

    let mut status = 0u32;
    let mut status_size = size_of::<u32>() as u32;
    // SAFETY: `handle` is an open request; headers and body are passed with their exact lengths and
    // outlive the calls; the buffer is a u32 with its exact size.
    let answered = unsafe {
        WinHttpSendRequest(
            handle,
            if headers.is_empty() {
                null()
            } else {
                headers.as_ptr()
            },
            headers.len() as u32,
            if body.is_empty() {
                null()
            } else {
                body.as_ptr().cast()
            },
            body.len() as u32,
            body.len() as u32,
            0,
        ) != 0
            && WinHttpReceiveResponse(handle, null_mut()) != 0
            && WinHttpQueryHeaders(
                handle,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&raw mut status).cast(),
                &mut status_size,
                null_mut(),
            ) != 0
    };
    if !answered {
        return Err(download_failed());
    }
    Ok(Answer {
        request,
        _connection: connection,
        _session: session,
        status,
    })
}

/// Passes each chunk of the answer to `on_chunk`. Fails if it is longer than `max_bytes`, or
/// `on_chunk` fails.
fn read(
    answer: &Answer,
    max_bytes: u64,
    mut on_chunk: impl FnMut(&[u8]) -> Result<(), DomainError>,
) -> Result<(), DomainError> {
    let handle = answer.request.0;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let mut read = 0u32;
        // SAFETY: the buffer is writable for the length passed.
        let ok = unsafe {
            WinHttpReadData(
                handle,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                &mut read,
            )
        };
        if ok == 0 {
            return Err(download_failed());
        }
        if read == 0 {
            return Ok(());
        }
        total += u64::from(read);
        if total > max_bytes {
            return Err(download_failed());
        }
        on_chunk(&buffer[..read as usize])?;
    }
}

/// Downloads `https://github.com{path}`. Fails if the answer is not 200.
fn get(
    path: &str,
    max_bytes: u64,
    on_chunk: impl FnMut(&[u8]) -> Result<(), DomainError>,
) -> Result<(), DomainError> {
    let answer = send(UPDATE_HOST, path, None)?;
    if answer.status != 200 {
        return Err(download_failed());
    }
    read(&answer, max_bytes, on_chunk)
}

/// Sends JSON and returns the status and the answer.
pub fn post_json(
    host: &str,
    path: &str,
    json: &str,
    max_bytes: u64,
) -> Result<(u32, Vec<u8>), DomainError> {
    let answer = send(host, path, Some(json))?;
    let mut body = Vec::new();
    read(&answer, max_bytes, |chunk| {
        body.extend_from_slice(chunk);
        Ok(())
    })?;
    Ok((answer.status, body))
}

/// Downloads a small text file.
pub fn fetch_small(path: &str, max_bytes: u64) -> Result<Vec<u8>, DomainError> {
    let mut body = Vec::new();
    get(path, max_bytes, |chunk| {
        body.extend_from_slice(chunk);
        Ok(())
    })?;
    Ok(body)
}

/// An installer that was checked and cannot be changed while this value exists: the open file
/// allows other programs to read it, but not to write, rename or delete it.
#[derive(Debug)]
pub struct CheckedInstaller {
    path: PathBuf,
    _lock: File,
}

/// Downloads the installer into `folder`, which is emptied first, and checks it.
/// `on_progress` gets the bytes received so far and returns an error to stop.
pub fn download_installer(
    update: &AvailableUpdate,
    folder: &Path,
    mut on_progress: impl FnMut(u64) -> Result<(), DomainError>,
) -> Result<CheckedInstaller, DomainError> {
    let not_saved =
        |_| DomainError::OperationFailed("The update could not be saved on this PC.".to_string());
    clear_downloads(folder);
    std::fs::create_dir_all(folder).map_err(not_saved)?;
    let path = folder.join(update.file_name());
    let result = (|| {
        let mut file = File::create(&path).map_err(not_saved)?;
        let mut received = 0u64;
        get(&update.download_path(), update.size_bytes, |chunk| {
            file.write_all(chunk).map_err(not_saved)?;
            received += chunk.len() as u64;
            on_progress(received)
        })?;
        file.sync_all().map_err(not_saved)?;
        drop(file);
        // The check reads the saved file through the handle that keeps it locked.
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .map_err(not_saved)?;
        update.verify(&lock)?;
        Ok(CheckedInstaller {
            path: path.clone(),
            _lock: lock,
        })
    })();
    if result.is_err() {
        clear_downloads(folder);
    }
    result
}

/// Deletes downloaded installers, for example the one the last update used.
pub fn clear_downloads(folder: &Path) {
    let _ = std::fs::remove_dir_all(folder);
}

/// Starts Windows Installer for a checked installer. Windows itself asks for permission. The
/// installer replaces this version and then opens DeskPilot (`AUTOLAUNCHAPP`, see wix/main.wxs),
/// so DeskPilot must quit right after this returns.
pub fn start_installer(installer: &CheckedInstaller) -> Result<(), DomainError> {
    let failed = || DomainError::OperationFailed("Windows couldn't start the update.".to_string());
    let mut buffer = [0u16; 260];
    // SAFETY: the buffer is writable for the length passed.
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(failed());
    }
    let msiexec = Path::new(&String::from_utf16_lossy(&buffer[..length])).join("msiexec.exe");
    Command::new(msiexec)
        .arg("/i")
        .arg(&installer.path)
        .args(["/passive", "/norestart", "AUTOLAUNCHAPP=True"])
        .spawn()
        .map(drop)
        .map_err(|_| failed())
}

/// True when the running program is the copy the MSI installed. A standalone `deskpilot.exe` or
/// one from Scoop must not be updated with the MSI: that would add a second DeskPilot.
pub fn is_installed_copy() -> bool {
    let installed = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(INSTALL_KEY, KEY_READ | KEY_WOW64_64KEY)
        .and_then(|key| key.get_value::<String, _>("InstallDir"))
        .ok()
        .and_then(|folder| normalize_windows_path(Path::new(&folder)));
    let running = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().and_then(normalize_windows_path));
    installed.is_some() && installed == running
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::updates::{MANIFEST_PATH, MAX_MANIFEST_BYTES, Version, newer_release};

    /// Uses the real latest release, so it needs the internet. CI runs it in its own step.
    #[test]
    #[ignore = "needs the internet; run with --ignored"]
    fn downloads_and_checks_the_real_latest_release() {
        let manifest = fetch_small(MANIFEST_PATH, MAX_MANIFEST_BYTES).unwrap();
        let update = newer_release(&manifest, Version::parse("0.0.1").unwrap())
            .unwrap()
            .unwrap();
        let folder = std::env::temp_dir().join(format!("deskpilot-update-{}", std::process::id()));

        let mut last = 0;
        let installer = download_installer(&update, &folder, |received| {
            last = received;
            Ok(())
        })
        .unwrap();
        assert_eq!(last, update.size_bytes);
        assert!(std::fs::write(&installer.path, b"changed").is_err());
        assert!(std::fs::remove_file(&installer.path).is_err());
        drop(installer);

        // Stopping leaves nothing behind.
        let stopped = download_installer(&update, &folder, |_| {
            Err(DomainError::OperationFailed("stop".to_string()))
        });
        assert!(stopped.is_err());
        assert!(!folder.exists());

        assert!(fetch_small("/youssefmanssouri/Deskpilot/does-not-exist", 1024).is_err());
        assert!(fetch_small(MANIFEST_PATH, 10).is_err());
    }
}
