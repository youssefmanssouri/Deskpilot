//! What fills the disk, and freeing it. Nothing is deleted unless the user confirmed it, and
//! files of the user only ever go to the Recycle Bin.

use crate::commands::quick_tools::check_enabled;
use crate::core::FileSearchStore;
use crate::core::file_search::SizedFileDto;
use crate::core::settings::SettingsStore;
use crate::core::temp_files::{SpaceDto, delete_old_files, measure_old_files};
use crate::error::{DomainError, IpcErrorDto};
use serde::Serialize;
use std::time::{Duration, Instant, SystemTime};
use tauri::State;

const MAX_BIG_FILES: usize = 5;
/// Also how many can be moved to the Recycle Bin at once.
const MAX_OLD_DOWNLOADS: usize = 200;
const OLD_AFTER: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// Long enough for a large folder, short enough to wait for.
const MEASURE_TIME: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceDto {
    pub recycle_bin: SpaceDto,
    pub temporary: SpaceDto,
    /// Not changed for three months, biggest first.
    pub old_downloads: Vec<SizedFileDto>,
    pub biggest: Vec<SizedFileDto>,
}

fn needs_confirmation() -> DomainError {
    DomainError::PermissionDenied("This command must be confirmed first.".to_string())
}

#[tauri::command(async)]
pub fn get_disk_space(
    settings: State<'_, SettingsStore>,
    files: State<'_, FileSearchStore>,
) -> Result<DiskSpaceDto, IpcErrorDto> {
    check_enabled(&settings)?;
    files.refresh_now(crate::platform::personal_folders);
    let now = SystemTime::now();
    let safe = crate::platform::is_safe_to_open;
    let before = now.checked_sub(OLD_AFTER).unwrap_or(SystemTime::UNIX_EPOCH);
    let old_downloads = files.old_downloads(MAX_OLD_DOWNLOADS, before, safe);
    let mut biggest = files.biggest(MAX_BIG_FILES + MAX_OLD_DOWNLOADS, safe);
    biggest.retain(|b| !old_downloads.iter().any(|o| o.file.id == b.file.id));
    biggest.truncate(MAX_BIG_FILES);
    let (bytes, count) = crate::platform::recycle_bin_size().unwrap_or_default();
    Ok(DiskSpaceDto {
        recycle_bin: SpaceDto { bytes, count },
        temporary: measure_old_files(&std::env::temp_dir(), now, Instant::now() + MEASURE_TIME),
        old_downloads,
        biggest,
    })
}

/// Moves files that a search or `get_disk_space` returned to the Recycle Bin.
#[tauri::command(async)]
pub fn recycle_files(
    files: State<'_, FileSearchStore>,
    file_ids: Vec<String>,
    confirmed: bool,
) -> Result<(), IpcErrorDto> {
    if !confirmed {
        return Err(needs_confirmation().into());
    }
    if file_ids.is_empty() || file_ids.len() > MAX_OLD_DOWNLOADS {
        return Err(DomainError::InvalidInput("Choose the files again.".to_string()).into());
    }
    let paths = file_ids
        .iter()
        .map(|id| files.resolve(id))
        .collect::<Result<Vec<_>, _>>()?;
    let result = crate::platform::move_to_recycle_bin(&paths);
    for (id, path) in file_ids.iter().zip(&paths) {
        if !path.exists() {
            files.forget(id);
        }
    }
    Ok(result?)
}

/// Deletes old temporary files for good. Returns what was freed.
#[tauri::command(async)]
pub fn delete_temporary_files(
    settings: State<'_, SettingsStore>,
    confirmed: bool,
) -> Result<SpaceDto, IpcErrorDto> {
    check_enabled(&settings)?;
    if !confirmed {
        return Err(needs_confirmation().into());
    }
    Ok(delete_old_files(&std::env::temp_dir(), SystemTime::now()))
}
