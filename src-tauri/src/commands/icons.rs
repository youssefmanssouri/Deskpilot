use std::path::PathBuf;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

use crate::core::app_icons::{AppIconCache, ICON_SIZE, resolve_icon_file, resolve_icon_source};
use crate::error::{DomainError, IpcErrorDto};
use crate::security::InputGuard;
use crate::state::AppState;

/// Returns the real icon of a catalog application as raw RGBA bytes (`ICON_SIZE` x
/// `ICON_SIZE`, top row first), or an empty buffer when it has no usable icon.
///
/// Takes a catalog ID only: the file is looked up in the in-memory catalog, checked by
/// `resolve_icon_source` or `resolve_icon_file`, and read on a blocking worker so the UI never
/// waits on disk.
/// Binary response avoids base64 and keeps the Content Security Policy unchanged.
#[tauri::command]
pub async fn get_application_icon(
    app: AppHandle,
    application_id: String,
) -> Result<Response, IpcErrorDto> {
    InputGuard::validate_application_id(&application_id).map_err(IpcErrorDto::from)?;

    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let cache = app.state::<AppIconCache>();
        // Unknown IDs are not cached: the catalog may simply not be loaded yet.
        let Some(application) = state
            .get_application(&application_id)
            .map_err(IpcErrorDto::from)?
        else {
            return Ok(Response::new(Vec::new()));
        };
        let target = application.target_path;
        let icon_file = application.icon_path;
        let aumid = application.package_aumid;

        let pixels = cache.get_or_load(&application_id, || {
            if let Some(aumid) = aumid.as_deref() {
                return crate::platform::extract_packaged_icon_rgba(aumid, ICON_SIZE);
            }
            let extract = |file: PathBuf| crate::platform::extract_icon_rgba(&file, ICON_SIZE);
            target
                .as_deref()
                .and_then(resolve_icon_source)
                .and_then(extract)
                .or_else(|| {
                    icon_file
                        .as_deref()
                        .and_then(resolve_icon_file)
                        .and_then(extract)
                })
        });
        Ok(Response::new(pixels.unwrap_or_default()))
    })
    .await
    .map_err(|_| {
        IpcErrorDto::from(DomainError::InternalError(
            "Failed to complete icon extraction task".to_string(),
        ))
    })?
}
