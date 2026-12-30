//! The preview of a file found by the quick launcher. Only the selected file is read.

use crate::commands::launcher_tools::switched_off;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::FileSearchStore;
use crate::core::file_preview::{
    MAX_TEXT_BYTES, PreviewKind, decode_text, extension_of, preview_kind,
};
use crate::core::settings::SettingsStore;
use crate::error::IpcErrorDto;
use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, Runtime, State};

/// Pixels on the longest side.
const MAX_SIDE: u32 = 1200;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilePreviewDto {
    /// The extension, such as "pdf".
    pub extension: String,
    pub bytes: u64,
    pub pages: Option<u32>,
    /// The start of a text file.
    pub text: Option<String>,
    /// Kept online only: it is not downloaded for a preview.
    pub is_online: bool,
}

fn file_to_show(
    settings: &SettingsStore,
    files: &FileSearchStore,
    file_id: &str,
) -> Result<PathBuf, IpcErrorDto> {
    if !settings.get()?.file_previews {
        return Err(switched_off().into());
    }
    Ok(files.resolve(file_id)?)
}

#[tauri::command(async)]
pub fn get_file_preview(
    settings: State<'_, SettingsStore>,
    files: State<'_, FileSearchStore>,
    file_id: String,
) -> Result<FilePreviewDto, IpcErrorDto> {
    let path = file_to_show(&settings, &files, &file_id)?;
    let is_online = crate::platform::is_online_only(&path);
    let kind = preview_kind(&path);
    let text = || {
        let mut bytes = Vec::new();
        let file = std::fs::File::open(&path).ok()?;
        file.take(MAX_TEXT_BYTES).read_to_end(&mut bytes).ok()?;
        Some(decode_text(&bytes))
    };
    Ok(FilePreviewDto {
        extension: extension_of(&path),
        bytes: std::fs::metadata(&path).map_or(0, |m| m.len()),
        pages: (kind == PreviewKind::Pdf && !is_online)
            .then(|| crate::platform::pdf_pages(&path))
            .flatten(),
        text: (kind == PreviewKind::Text && !is_online)
            .then(text)
            .flatten(),
        is_online,
    })
}

/// A picture of the file; empty when Windows has none.
#[tauri::command(async)]
pub fn get_file_picture(
    settings: State<'_, SettingsStore>,
    files: State<'_, FileSearchStore>,
    file_id: String,
) -> Result<Response, IpcErrorDto> {
    let path = file_to_show(&settings, &files, &file_id)?;
    if crate::platform::is_online_only(&path) {
        return Ok(Response::new(Vec::new()));
    }
    let picture = match preview_kind(&path) {
        PreviewKind::Picture => crate::platform::read_picture(&path, Some((MAX_SIDE, MAX_SIDE)))
            .ok()
            .map(|p| p.flat().bmp()),
        PreviewKind::Pdf => crate::platform::pdf_first_page(&path, MAX_SIDE),
        PreviewKind::Text => None,
        PreviewKind::Other => crate::platform::thumbnail(&path, MAX_SIDE).map(|p| p.flat().bmp()),
    };
    Ok(Response::new(picture.unwrap_or_default()))
}

#[tauri::command]
pub fn set_file_previews<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.file_previews = enabled)?;
    notify(&app)
}
