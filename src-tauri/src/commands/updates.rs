//! In-app updates. The page can ask "is there a newer version?" and "install it"; what is
//! downloaded and run is decided here, from the latest release only (see `core::updates`).

use crate::core::settings::SettingsStore;
use crate::core::updates::{UpdateDto, UpdateState, Version, release_page_url};
use crate::error::{DomainError, IpcErrorDto};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};

/// Download progress, sent to all windows.
pub const UPDATE_PROGRESS_EVENT: &str = "deskpilot://update-progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressDto {
    pub received_bytes: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckDto {
    pub update: Option<UpdateDto>,
    /// False for a standalone copy, which the installer must not replace.
    pub can_install: bool,
}

fn current_version() -> Result<Version, DomainError> {
    Version::parse(env!("CARGO_PKG_VERSION"))
        .ok_or_else(|| DomainError::InternalError("Invalid app version".to_string()))
}

#[cfg(target_os = "windows")]
fn latest_update() -> Result<Option<crate::core::updates::AvailableUpdate>, DomainError> {
    use crate::core::updates::{MANIFEST_PATH, MAX_MANIFEST_BYTES, newer_release};
    let manifest =
        crate::platform::fetch_small(MANIFEST_PATH, MAX_MANIFEST_BYTES).map_err(|_| {
            DomainError::Unavailable(
            "DeskPilot couldn't check for updates. Check your internet connection and try again."
                .to_string(),
        )
        })?;
    newer_release(&manifest, current_version()?)
}

/// Asks GitHub for the latest version. An `automatic` check does nothing, and contacts nobody,
/// when the user switched update checks off.
#[tauri::command(async)]
pub fn check_for_update<R: Runtime>(
    app: AppHandle<R>,
    settings: State<'_, SettingsStore>,
    automatic: bool,
) -> Result<UpdateCheckDto, IpcErrorDto> {
    if automatic && !settings.get()?.check_updates {
        return Err(DomainError::PermissionDenied("Update checks are off.".to_string()).into());
    }
    #[cfg(target_os = "windows")]
    {
        let update = latest_update()?.as_ref().map(UpdateDto::from);
        let can_install = crate::platform::is_installed_copy();
        if let Some(update) = update.as_ref().filter(|_| automatic && can_install) {
            crate::commands::app_alerts::notify_about_deskpilot(&app, &update.version);
        }
        Ok(UpdateCheckDto {
            update,
            can_install,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err(DomainError::Unavailable("Updates need Windows.".to_string()).into())
    }
}

/// Downloads the latest version, checks it, starts its installer and quits DeskPilot. Returns
/// an error, with DeskPilot still running, if anything before that fails or is cancelled.
#[tauri::command(async)]
pub fn install_update<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, UpdateState>,
) -> Result<(), IpcErrorDto> {
    let _running = state.begin()?;
    #[cfg(target_os = "windows")]
    {
        use tauri::Emitter;
        if !crate::platform::is_installed_copy() {
            return Err(DomainError::PermissionDenied(
                "This copy of DeskPilot can't update itself. Download the new version instead."
                    .to_string(),
            )
            .into());
        }
        let update = latest_update()?
            .ok_or_else(|| DomainError::NotFound("DeskPilot is already up to date.".to_string()))?;
        let mut shown_percent = u64::MAX;
        let installer = crate::platform::download_installer(
            &update,
            &downloads_folder(&app)?,
            |received_bytes| {
                if state.is_cancelled() {
                    return Err(DomainError::OperationFailed(
                        "The update was cancelled.".to_string(),
                    ));
                }
                let percent = received_bytes * 100 / update.size_bytes;
                if percent != shown_percent {
                    shown_percent = percent;
                    let _ = app.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateProgressDto {
                            received_bytes,
                            size_bytes: update.size_bytes,
                        },
                    );
                }
                Ok(())
            },
        )?;
        crate::platform::start_installer(&installer)?;
        app.state::<crate::state::AppState>().set_quitting(true);
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err(DomainError::Unavailable("Updates need Windows.".to_string()).into())
    }
}

#[tauri::command]
pub fn cancel_update(state: State<'_, UpdateState>) {
    state.cancel();
}

/// Opens the release page of a version in the browser. Only the version can be chosen.
#[tauri::command(async)]
pub fn open_release_page(version: String) -> Result<(), IpcErrorDto> {
    let version = Version::parse(&version)
        .ok_or_else(|| DomainError::InvalidInput("Invalid version.".to_string()))?;
    let url = release_page_url(version);
    #[cfg(target_os = "windows")]
    return Ok(crate::platform::open_web_page(&url)?);
    #[cfg(not(target_os = "windows"))]
    Err(DomainError::Unavailable(format!("Can't open {url} here.")).into())
}

/// Folder that only ever holds a downloaded installer.
fn downloads_folder<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, DomainError> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|_| {
            DomainError::OperationFailed("The update could not be saved on this PC.".to_string())
        })
}

/// Removes the installer of an earlier update. Called at startup.
pub fn remove_old_downloads<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "windows")]
    if let Ok(folder) = downloads_folder(app) {
        std::thread::spawn(move || crate::platform::clear_downloads(&folder));
    }
    #[cfg(not(target_os = "windows"))]
    let _ = downloads_folder(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_version_is_one_updates_can_compare() {
        assert!(current_version().is_ok());
    }
}
