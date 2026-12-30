//! In-app updates: which release is newest, and whether a downloaded installer is the right one.
//!
//! - The source is fixed: the `build-manifest.json` file attached to DeskPilot's latest GitHub
//!   release. It already lists the installer's name, size and SHA-256. The UI never supplies an
//!   address, a file name or a version to install.
//! - The manifest is treated as untrusted: only a newer `x.y.z` version whose installer has the
//!   expected name, a plausible size and a SHA-256 is accepted. Older versions are ignored.
//! - No Tauri or Windows dependencies, so it is unit-testable on any platform.

use crate::error::DomainError;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};

pub const UPDATE_HOST: &str = "github.com";
pub const MANIFEST_PATH: &str =
    "/youssefmanssouri/Deskpilot/releases/latest/download/build-manifest.json";
const RELEASES_PATH: &str = "/youssefmanssouri/Deskpilot/releases";

pub const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const MAX_INSTALLER_BYTES: u64 = 200 * 1024 * 1024;

/// A plain `major.minor.patch` version. Pre-release and build suffixes are not accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u32, u32, u32);

impl Version {
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split('.').map(|part| {
            let number = part.parse::<u32>().ok()?;
            // Rejects "+1", "01" and similar spellings that would not round-trip.
            (number.to_string() == part).then_some(number)
        });
        let version = Self(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvailableUpdate {
    pub version: Version,
    pub size_bytes: u64,
    sha256: String,
}

impl AvailableUpdate {
    pub fn file_name(&self) -> String {
        installer_name(self.version)
    }

    pub fn download_path(&self) -> String {
        format!(
            "{RELEASES_PATH}/download/v{}/{}",
            self.version,
            self.file_name()
        )
    }

    /// Reads the whole installer and checks its size and SHA-256 against the manifest.
    pub fn verify(&self, mut installer: impl Read) -> Result<(), DomainError> {
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 64 * 1024];
        let mut total = 0u64;
        loop {
            let read = installer.read(&mut buffer).map_err(|_| download_failed())?;
            if read == 0 {
                break;
            }
            total += read as u64;
            hasher.update(&buffer[..read]);
        }
        let actual: String = hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        if total == self.size_bytes && actual == self.sha256 {
            Ok(())
        } else {
            Err(DomainError::OperationFailed(
                "The downloaded update didn't match the published one, so it was not installed."
                    .to_string(),
            ))
        }
    }
}

fn installer_name(version: Version) -> String {
    format!("deskpilot_{version}_x64_en-US.msi")
}

/// Page with the notes of one release.
pub fn release_page_url(version: Version) -> String {
    format!("https://{UPDATE_HOST}{RELEASES_PATH}/tag/v{version}")
}

pub fn download_failed() -> DomainError {
    DomainError::Unavailable(
        "The update could not be downloaded. Check your internet connection and try again."
            .to_string(),
    )
}

/// The release described by `manifest`, or `None` when it is not newer than `current`.
pub fn newer_release(
    manifest: &[u8],
    current: Version,
) -> Result<Option<AvailableUpdate>, DomainError> {
    let unreadable = || {
        DomainError::Unavailable("The latest release could not be read. Try again later.".into())
    };
    let bytes = manifest.strip_prefix(b"\xef\xbb\xbf").unwrap_or(manifest);
    let value: Value = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    let version = value["application"]["version"]
        .as_str()
        .and_then(Version::parse)
        .ok_or_else(unreadable)?;
    if version <= current {
        return Ok(None);
    }
    let name = installer_name(version);
    let installer = value["artifacts"]
        .as_array()
        .and_then(|list| list.iter().find(|a| a["filename"] == name.as_str()))
        .ok_or_else(unreadable)?;
    let size_bytes = installer["size_bytes"]
        .as_u64()
        .filter(|size| (1..=MAX_INSTALLER_BYTES).contains(size))
        .ok_or_else(unreadable)?;
    let sha256 = installer["sha256"]
        .as_str()
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(unreadable)?
        .to_ascii_lowercase();
    Ok(Some(AvailableUpdate {
        version,
        size_bytes,
        sha256,
    }))
}

/// What the UI is told about a newer release.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDto {
    pub version: String,
    pub size_bytes: u64,
}

impl From<&AvailableUpdate> for UpdateDto {
    fn from(update: &AvailableUpdate) -> Self {
        Self {
            version: update.version.to_string(),
            size_bytes: update.size_bytes,
        }
    }
}

/// Allows one update at a time and lets the UI cancel its download.
#[derive(Debug, Default)]
pub struct UpdateState {
    busy: AtomicBool,
    cancelled: AtomicBool,
}

impl UpdateState {
    /// Marks an update as running until the returned guard is dropped.
    pub fn begin(&self) -> Result<UpdateGuard<'_>, DomainError> {
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err(DomainError::Unavailable(
                "An update is already running.".to_string(),
            ));
        }
        self.cancelled.store(false, Ordering::Release);
        Ok(UpdateGuard(self))
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

pub struct UpdateGuard<'a>(&'a UpdateState);

impl Drop for UpdateGuard<'_> {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SHA_OF_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    fn manifest(version: &str, file: &str, size: Value, sha: &str) -> Vec<u8> {
        json!({
            "application": { "name": "DeskPilot", "version": version },
            "artifacts": [
                { "filename": "deskpilot.exe", "size_bytes": 9, "sha256": "0".repeat(64) },
                { "filename": file, "size_bytes": size, "sha256": sha },
            ],
        })
        .to_string()
        .into_bytes()
    }

    fn valid(version: &str) -> Vec<u8> {
        let file = format!("deskpilot_{version}_x64_en-US.msi");
        manifest(version, &file, json!(3), SHA_OF_ABC)
    }

    #[test]
    fn versions_compare_by_number_and_reject_other_spellings() {
        assert!(v("0.10.0") > v("0.9.9"));
        assert!(v("1.0.0") > v("0.99.99"));
        for bad in [
            "",
            "1",
            "1.2",
            "1.2.3.4",
            "v1.2.3",
            "1.2.3-beta",
            "01.2.3",
            "+1.2.3",
            "1..3",
            "1.2.3/../x",
            "1.2.99999999999",
        ] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_a_newer_release_is_offered() {
        let update = newer_release(&valid("0.9.0"), v("0.8.0")).unwrap().unwrap();
        assert_eq!(
            update.download_path(),
            "/youssefmanssouri/Deskpilot/releases/download/v0.9.0/deskpilot_0.9.0_x64_en-US.msi"
        );
        assert_eq!(newer_release(&valid("0.8.0"), v("0.8.0")).unwrap(), None);
        assert_eq!(newer_release(&valid("0.7.0"), v("0.8.0")).unwrap(), None);
    }

    #[test]
    fn a_manifest_written_by_powershell_with_a_byte_order_mark_is_read() {
        let mut bytes = b"\xef\xbb\xbf".to_vec();
        bytes.extend(valid("0.9.0"));
        assert!(newer_release(&bytes, v("0.8.0")).unwrap().is_some());
    }

    #[test]
    fn a_damaged_or_unexpected_manifest_is_refused() {
        let name = "deskpilot_0.9.0_x64_en-US.msi";
        for bytes in [
            b"not json".to_vec(),
            b"{}".to_vec(),
            manifest("0.9.0-beta", name, json!(3), SHA_OF_ABC),
            manifest("0.9.0", "other.msi", json!(3), SHA_OF_ABC),
            manifest("0.9.0", name, json!(0), SHA_OF_ABC),
            manifest("0.9.0", name, json!(MAX_INSTALLER_BYTES + 1), SHA_OF_ABC),
            manifest("0.9.0", name, json!("3"), SHA_OF_ABC),
            manifest("0.9.0", name, json!(3), "abc"),
            manifest("0.9.0", name, json!(3), &"g".repeat(64)),
        ] {
            assert!(newer_release(&bytes, v("0.8.0")).is_err());
        }
    }

    #[test]
    fn an_installer_must_match_the_published_size_and_hash() {
        let update = newer_release(&valid("0.9.0"), v("0.8.0")).unwrap().unwrap();
        assert!(update.verify(&b"abc"[..]).is_ok());
        assert!(update.verify(&b"abd"[..]).is_err());
        assert!(update.verify(&b"abcd"[..]).is_err());
        assert!(update.verify(&b""[..]).is_err());
    }

    #[test]
    fn one_update_runs_at_a_time_and_a_cancel_does_not_carry_over() {
        let state = UpdateState::default();
        let first = state.begin().unwrap();
        assert!(state.begin().is_err());
        state.cancel();
        assert!(state.is_cancelled());
        drop(first);
        let _second = state.begin().unwrap();
        assert!(!state.is_cancelled());
    }
}
