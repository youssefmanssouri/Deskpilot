//! Copying and saving pictures that DeskPilot drew: the weekly card and screenshots.

use crate::core::pictures::is_plain_picture_name;
use crate::error::{DomainError, IpcErrorDto};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Runtime, WebviewWindow};

const MAX_PNG_BYTES: usize = 100 * 1024 * 1024;

/// The PNG file sent as the raw body of a request.
pub(super) fn png_of(request: &Request<'_>) -> Result<Vec<u8>, DomainError> {
    match request.body() {
        InvokeBody::Raw(png) if png.starts_with(b"\x89PNG") && png.len() <= MAX_PNG_BYTES => {
            Ok(png.clone())
        }
        _ => Err(DomainError::InvalidInput(
            "This is not a picture.".to_string(),
        )),
    }
}

fn handle_of<R: Runtime>(window: &WebviewWindow<R>) -> usize {
    window.hwnd().map_or(0, |handle| handle.0 as usize)
}

#[tauri::command(async)]
pub fn copy_picture<R: Runtime>(
    window: WebviewWindow<R>,
    request: Request<'_>,
) -> Result<(), IpcErrorDto> {
    let png = png_of(&request)?;
    let picture = crate::platform::decode_picture(png.clone(), None)?;
    Ok(crate::platform::write_picture(
        handle_of(&window),
        png,
        &picture,
    )?)
}

/// Saves a picture where the user chooses. Returns whether they did.
#[tauri::command(async)]
pub fn save_picture<R: Runtime>(
    window: WebviewWindow<R>,
    request: Request<'_>,
) -> Result<bool, IpcErrorDto> {
    let png = png_of(&request)?;
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .filter(|name| is_plain_picture_name(name))
        .ok_or_else(|| DomainError::InvalidInput("This file name can't be used.".to_string()))?;
    let Some(path) = crate::platform::pick_picture_place(handle_of(&window), name)? else {
        return Ok(false);
    };
    std::fs::write(path, png)
        .map_err(|_| DomainError::OperationFailed("The picture couldn't be saved.".to_string()))?;
    Ok(true)
}
