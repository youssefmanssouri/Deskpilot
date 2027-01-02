//! Asks Microsoft Defender, the antivirus of Windows, whether files are harmful. Runs its own
//! program with fixed arguments and no shell. DeskPilot never changes a setting of it.

use crate::core::security_check::{Detection, newest_version, parse_detections};
use crate::error::DomainError;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::core::{HRESULT, s, w};

const LOOK_EVERY: Duration = Duration::from_millis(50);
const DRIVE_REMOVABLE: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScanAnswer {
    Clean,
    Harmful(Vec<Detection>),
    Stopped,
}

/// The newest copy of Microsoft Defender's program.
fn program() -> Option<PathBuf> {
    let folder = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let updated = folder("ProgramData").and_then(|data| {
        let platform = data.join(r"Microsoft\Windows Defender\Platform");
        let names = std::fs::read_dir(&platform)
            .ok()?
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        Some(platform.join(newest_version(names)?).join("MpCmdRun.exe"))
    });
    let built_in = folder("ProgramFiles").map(|p| p.join(r"Windows Defender\MpCmdRun.exe"));
    [updated, built_in]
        .into_iter()
        .flatten()
        .find(|p| p.is_absolute() && p.is_file())
}

fn no_answer() -> DomainError {
    DomainError::Unavailable(
        "Microsoft Defender didn't answer. It may be off because you use another antivirus."
            .to_string(),
    )
}

/// Checks a file, or a folder with everything in it. Nothing is changed or removed. Also looks at
/// what the user excluded in Windows Security.
pub fn scan(path: &Path, is_stopped: &dyn Fn() -> bool) -> Result<ScanAnswer, DomainError> {
    run(path, &["-DisableRemediation"], is_stopped)
}

/// Lets Microsoft Defender put a harmful file in its quarantine, as its settings say.
pub fn quarantine(path: &Path) -> Result<(), DomainError> {
    run(path, &[], &|| false).map(|_| ())
}

fn run(
    path: &Path,
    options: &[&str],
    is_stopped: &dyn Fn() -> bool,
) -> Result<ScanAnswer, DomainError> {
    let mut child = Command::new(program().ok_or_else(no_answer)?)
        .args(["-Scan", "-ScanType", "3", "-File"])
        .arg(path)
        .args(options)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|_| no_answer())?;
    let mut output = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(output) = &mut output {
            let _ = output.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if is_stopped() => {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(ScanAnswer::Stopped);
            }
            Ok(None) => std::thread::sleep(LOOK_EVERY),
            Err(_) => return Err(no_answer()),
        }
    };
    let detections = parse_detections(&reader.join().unwrap_or_default());
    // The code for "harmful" is also the one for "it didn't work".
    match status.code() {
        _ if !detections.is_empty() => Ok(ScanAnswer::Harmful(detections)),
        Some(0) => Ok(ScanAnswer::Clean),
        _ => Err(no_answer()),
    }
}

/// Whether an antivirus watches this PC all the time, as Windows Security sees it. `None` when
/// Windows doesn't say, such as on Windows Server.
pub fn is_live_protection_on() -> Option<bool> {
    const ANTIVIRUS: u32 = 4;
    const GOOD: i32 = 0;
    type Health = unsafe extern "system" fn(u32, *mut i32) -> HRESULT;
    let mut health = -1;
    // SAFETY: loaded from the Windows folder only, and not linked because Windows Server may not
    // have it. The type is the documented one of WscGetSecurityProviderHealth. The library stays
    // loaded, so the function stays valid.
    let result = unsafe {
        let library = LoadLibraryExW(
            w!("wscapi.dll"),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
        if library.is_null() {
            return None;
        }
        let function = GetProcAddress(library, s!("WscGetSecurityProviderHealth"))?;
        let function =
            std::mem::transmute::<unsafe extern "system" fn() -> isize, Health>(function);
        function(ANTIVIRUS, &mut health)
    };
    // S_FALSE means that the service behind it doesn't run.
    (result == 0).then_some(health == GOOD)
}

/// USB sticks and memory cards that are plugged in, such as `E:\`.
pub fn removable_drives() -> Vec<PathBuf> {
    // SAFETY: a query without arguments.
    let drives = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| drives & (1 << i) != 0)
        .map(|i| format!("{}:\\", char::from(b'A' + i)))
        .filter(|root| {
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            // SAFETY: `wide` ends with a zero and lives through the call.
            unsafe { GetDriveTypeW(wide.as_ptr()) == DRIVE_REMOVABLE }
        })
        .map(PathBuf::from)
        .filter(|root| root.exists())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file every antivirus calls harmful on purpose, although it does nothing. Written in two
    /// parts, so this source file itself is not reported.
    fn harmless_test_virus() -> String {
        [
            r"X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD",
            "-ANTIVIRUS-TEST-FILE!$H+H*",
        ]
        .concat()
    }

    #[test]
    fn finds_a_test_virus_and_leaves_the_rest_alone() {
        if program().is_none() {
            return;
        }
        let folder = std::env::temp_dir().join(format!("deskpilot été {}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("fine.txt"), "hello").unwrap();
        let first = scan(&folder, &|| false);
        println!("Microsoft Defender says: {first:?}");
        // Switched off on some test machines.
        if let Ok(answer) = first {
            assert_eq!(answer, ScanAnswer::Clean);
            let bad = folder.join("bad.com");
            // Live protection may take it away before the check can.
            if std::fs::write(&bad, harmless_test_virus()).is_ok() && bad.exists() {
                let answer = scan(&folder, &|| false);
                println!("Microsoft Defender says: {answer:?}");
                if bad.exists() {
                    let Ok(ScanAnswer::Harmful(found)) = answer else {
                        panic!("not found: {answer:?}");
                    };
                    assert_eq!(found.len(), 1);
                    // The same file: the temporary folder may be given by its short name.
                    let full = |path: &Path| std::fs::canonicalize(path).unwrap();
                    assert_eq!(full(&found[0].path), full(&bad));
                }
            }
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn can_be_stopped_and_says_when_it_fails() {
        if program().is_none() {
            return;
        }
        let missing = std::env::temp_dir().join("deskpilot-is-not-there");
        assert!(scan(&missing, &|| false).is_err());
        let stopped = scan(&std::env::temp_dir(), &|| true);
        assert!(matches!(stopped, Ok(ScanAnswer::Stopped)), "{stopped:?}");
    }

    #[test]
    fn asks_windows_about_live_protection() {
        println!("Live protection: {:?}", is_live_protection_on());
        for drive in removable_drives() {
            assert!(drive.is_absolute());
        }
    }
}
