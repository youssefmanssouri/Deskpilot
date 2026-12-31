//! Runs winget, the package manager that comes with Windows, with fixed arguments and no shell.

use crate::core::winget::parse_progress;
use crate::error::DomainError;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

/// Longest time for a list. Installing has no limit: some apps are big.
const LIST_TIMEOUT: Duration = Duration::from_secs(45);

fn start(args: &[&str]) -> Result<Child, DomainError> {
    let missing = || {
        DomainError::OperationFailed(
            "winget isn't on this PC. “App Installer” from the Microsoft Store brings it."
                .to_string(),
        )
    };
    let program = std::env::var_os("LOCALAPPDATA")
        .map(|folder| PathBuf::from(folder).join(r"Microsoft\WindowsApps\winget.exe"))
        .filter(|path| path.is_absolute())
        .ok_or_else(missing)?;
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn()
        .map_err(|_| missing())
}

/// What winget printed for a search or a list.
pub fn winget_list(args: &[&str]) -> Result<String, DomainError> {
    let mut child = start(args)?;
    let mut output = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(output) = &mut output {
            let _ = output.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let started = Instant::now();
    while matches!(child.try_wait(), Ok(None)) {
        if started.elapsed() > LIST_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(DomainError::OperationFailed(
                "winget took too long. Check the internet connection.".to_string(),
            ));
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    // "Nothing found" is an exit code too, so it isn't looked at: there are no rows then.
    Ok(reader.join().unwrap_or_default())
}

/// Installs or updates one app and tells how much was downloaded, in percent.
pub fn winget_install(
    id: &str,
    is_update: bool,
    mut on_progress: impl FnMut(u8),
) -> Result<(), DomainError> {
    let mut child = start(&[
        if is_update { "upgrade" } else { "install" },
        "--id",
        id,
        "--exact",
        "--source",
        "winget",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
    ])?;
    if let Some(output) = &mut child.stdout {
        let mut buffer = [0; 1024];
        let mut tail = Vec::new();
        while let Ok(read @ 1..) = output.read(&mut buffer) {
            tail.extend_from_slice(&buffer[..read]);
            let start = tail.len().saturating_sub(600);
            tail.drain(..start);
            if let Some(percent) = parse_progress(&String::from_utf8_lossy(&tail)) {
                on_progress(percent);
            }
        }
    }
    let code = child
        .wait()
        .map_or(-1, |status| status.code().unwrap_or(-1));
    // Installed, but Windows must restart to finish.
    const RESTART_NEEDED: u32 = 0x8A15_0109;
    if code == 0 || code as u32 == RESTART_NEEDED {
        Ok(())
    } else {
        Err(DomainError::OperationFailed(format!(
            "winget couldn't finish this. Its code is {:#010x}.",
            code as u32
        )))
    }
}
