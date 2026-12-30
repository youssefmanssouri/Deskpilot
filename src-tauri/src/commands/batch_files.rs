//! Many files at once. The page never sends a path: files are chosen in Windows' own dialog and
//! stay in the backend.

use crate::core::batch_files::{
    BatchChange, DoneFile, MAX_FILES, PlannedFile, format_for, plan, rename_all,
};
use crate::core::file_preview::is_picture;
use crate::error::{DomainError, IpcErrorDto};
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{Emitter, Runtime, State, WebviewWindow};

/// Sent after each changed picture, with how many are done.
pub const BATCH_PROGRESS_EVENT: &str = "deskpilot://batch-progress";

#[derive(Default)]
pub struct BatchStore {
    chosen: Mutex<Vec<PathBuf>>,
    /// The last change, until it is undone.
    last: Mutex<Vec<DoneFile>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchFilesDto {
    pub names: Vec<String>,
    pub bytes: u64,
    /// Only then the type and size can change.
    pub all_pictures: bool,
    pub can_undo: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchResultDto {
    pub changed: usize,
    /// Files Windows couldn't read; they stay as they are.
    pub skipped: Vec<String>,
    pub bytes: u64,
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn size_of_file(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |m| m.len())
}

fn describe(batch: &BatchStore) -> BatchFilesDto {
    let chosen = lock(&batch.chosen);
    BatchFilesDto {
        names: chosen.iter().map(|p| name_of(p)).collect(),
        bytes: chosen.iter().map(|p| size_of_file(p)).sum(),
        all_pictures: !chosen.is_empty() && chosen.iter().all(|p| is_picture(p)),
        can_undo: !lock(&batch.last).is_empty(),
    }
}

#[tauri::command(async)]
pub fn get_batch_files(batch: State<'_, BatchStore>) -> BatchFilesDto {
    describe(&batch)
}

#[tauri::command(async)]
pub fn pick_batch_files<R: Runtime>(
    window: WebviewWindow<R>,
    batch: State<'_, BatchStore>,
) -> Result<BatchFilesDto, IpcErrorDto> {
    let handle = window.hwnd().map_or(0, |handle| handle.0 as usize);
    if let Some(files) = crate::platform::pick_files(handle)? {
        if files.len() > MAX_FILES {
            return Err(
                DomainError::InvalidInput("Choose up to 500 files at once.".to_string()).into(),
            );
        }
        *lock(&batch.chosen) = files;
    }
    Ok(describe(&batch))
}

/// The new name of every chosen file, in order. Changes nothing.
#[tauri::command(async)]
pub fn preview_batch(
    batch: State<'_, BatchStore>,
    change: BatchChange,
) -> Result<Vec<String>, IpcErrorDto> {
    let planned = plan(&lock(&batch.chosen), &change, Path::exists)?;
    Ok(planned.iter().map(|p| name_of(&p.to)).collect())
}

/// Writes one changed picture as a new file. Never touches an existing one.
fn make_picture(file: &PlannedFile, change: &BatchChange) -> Result<u64, DomainError> {
    let within = change.max_width.map(|w| (w, u32::MAX));
    let picture = crate::platform::read_picture(&file.from, within)?;
    let bytes = crate::platform::encode_picture(picture, format_for(&file.from, change.new_type))?;
    let failed =
        |_| DomainError::OperationFailed("The new pictures couldn't be saved.".to_string());
    std::fs::File::create_new(&file.to)
        .and_then(|mut new| new.write_all(&bytes))
        .map_err(failed)?;
    Ok(bytes.len() as u64)
}

#[tauri::command(async)]
pub fn run_batch<R: Runtime>(
    window: WebviewWindow<R>,
    batch: State<'_, BatchStore>,
    change: BatchChange,
) -> Result<BatchResultDto, IpcErrorDto> {
    // Kept locked, so that two changes can never run at the same time.
    let mut chosen = lock(&batch.chosen);
    let planned = plan(&chosen, &change, Path::exists)?;
    let mut result = BatchResultDto {
        changed: 0,
        skipped: Vec::new(),
        bytes: 0,
    };
    let mut done = Vec::new();
    if change.makes_pictures() {
        for (i, file) in planned.iter().enumerate() {
            match make_picture(file, &change) {
                Ok(bytes) => {
                    result.bytes += bytes;
                    done.push(DoneFile::Created(file.to.clone()));
                }
                Err(_) => result.skipped.push(name_of(&file.from)),
            }
            let _ = window.emit(BATCH_PROGRESS_EVENT, i + 1);
        }
        if done.is_empty() {
            return Err(DomainError::OperationFailed(
                "The new pictures couldn't be made.".to_string(),
            )
            .into());
        }
    } else {
        done = rename_all(&planned)?;
        result.bytes = planned.iter().map(|p| size_of_file(&p.to)).sum();
    }
    result.changed = done.len();
    if !done.is_empty() {
        *lock(&batch.last) = done;
        chosen.clear();
    }
    Ok(result)
}

/// Gives renamed files their old names back and moves new pictures to the Recycle Bin.
#[tauri::command(async)]
pub fn undo_batch(batch: State<'_, BatchStore>) -> Result<BatchFilesDto, IpcErrorDto> {
    let mut last = lock(&batch.last);
    let mut renamed = Vec::new();
    let mut created = Vec::new();
    for file in last.iter() {
        match file {
            DoneFile::Renamed { from, to } => renamed.push(PlannedFile {
                from: to.clone(),
                to: from.clone(),
            }),
            DoneFile::Created(path) if path.exists() => created.push(path.clone()),
            DoneFile::Created(_) => {}
        }
    }
    rename_all(&renamed)?;
    if !created.is_empty() {
        crate::platform::move_to_recycle_bin(&created)?;
    }
    last.clear();
    drop(last);
    Ok(describe(&batch))
}
