//! Size of every app, and "Uninstall". DeskPilot deletes nothing itself: it opens the app's own
//! uninstaller, or the Windows page for apps that have none it can check.

use crate::core::installed_apps::{entries_of, is_deskpilot, own_folder, uninstaller_of};
use crate::core::windows_settings::settings_page_uri;
use crate::error::{DomainError, IpcErrorDto};
use crate::models::DiscoveredApplication;
use crate::platform;
use crate::security::InputGuard;
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Sent when an uninstaller has ended.
pub const UNINSTALL_ENDED_EVENT: &str = "deskpilot://uninstall-ended";
const INSTALLED_APPS_PAGE: &str = "installed-apps";
/// For one folder and for all of them. What is not done then stays unknown.
const ONE_FOLDER: Duration = Duration::from_secs(8);
const ALL_FOLDERS: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Removal {
    /// The app's own uninstaller.
    Uninstaller,
    /// "Installed apps" in Windows Settings.
    WindowsSettings,
    /// Part of Windows, or nothing that Windows lists as installed.
    None,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppDetailsDto {
    pub application_id: String,
    pub size_bytes: Option<u64>,
    pub removal: Removal,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UninstallEndedDto {
    pub application_id: String,
    pub is_removed: bool,
}

/// Sizes that were measured, and the app whose uninstaller is open.
#[derive(Default)]
pub struct AppDetailsStore {
    measured: Mutex<HashMap<PathBuf, Option<u64>>>,
    removing: Mutex<Option<String>>,
}

impl AppDetailsStore {
    fn size_of(&self, folder: &Path, measure_until: Option<Instant>) -> Option<u64> {
        let lock = || self.measured.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = lock().get(folder) {
            return *known;
        }
        let until = measure_until.filter(|until| *until > Instant::now())?;
        let size = platform::folder_size(folder, until.min(Instant::now() + ONE_FOLDER));
        lock().insert(folder.to_path_buf(), size);
        size
    }
}

/// Sizes and how each app is removed. Sizes that Windows doesn't know are only added with
/// `measure`, because adding up the files of a big app takes a while.
#[tauri::command(async)]
pub fn get_app_details(
    state: State<'_, AppState>,
    store: State<'_, AppDetailsStore>,
    measure: bool,
) -> Result<Vec<AppDetailsDto>, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot()?;
    let entries = platform::read_installed_entries();
    let until = measure.then(|| Instant::now() + ALL_FOLDERS);
    Ok(apps
        .into_iter()
        .map(|app| {
            let (size_bytes, removal) = if let Some(aumid) = &app.package_aumid {
                let folder = platform::package_folder(aumid);
                let is_windows = folder
                    .as_deref()
                    .is_none_or(platform::is_in_windows_folder);
                (
                    folder.and_then(|f| store.size_of(&f, until)),
                    if is_windows {
                        Removal::None
                    } else {
                        Removal::WindowsSettings
                    },
                )
            } else {
                let found = entries_of(&app, &entries);
                let size = found.iter().filter_map(|e| e.size_bytes).max().or_else(|| {
                    let parent = app
                        .target_path
                        .as_deref()
                        .and_then(|t| Path::new(t).parent())
                        .and_then(Path::to_str);
                    found
                        .iter()
                        .filter_map(|e| e.install_location.as_deref())
                        .chain(app.install_location.as_deref())
                        .chain(parent)
                        .find_map(own_folder)
                        .and_then(|folder| store.size_of(&folder, until))
                });
                let removal = if is_deskpilot(&app) {
                    Removal::None
                } else if found
                    .iter()
                    .any(|e| uninstaller_of(e, &|p| p.is_file()).is_some())
                {
                    Removal::Uninstaller
                } else if found
                    .iter()
                    .any(|e| e.is_msi || e.uninstall_command.is_some())
                {
                    Removal::WindowsSettings
                } else {
                    Removal::None
                };
                (size, removal)
            };
            AppDetailsDto {
                application_id: app.id,
                size_bytes,
                removal,
            }
        })
        .collect())
}

fn find_app(state: &AppState, id: &str) -> Result<DiscoveredApplication, DomainError> {
    InputGuard::validate_application_id(id)?;
    let app = state
        .get_application(id)?
        .ok_or_else(|| DomainError::NotFound("This app is not in the list.".to_string()))?;
    if is_deskpilot(&app) {
        return Err(DomainError::InvalidInput(
            "DeskPilot can't uninstall itself. Use Installed apps in Windows Settings.".to_string(),
        ));
    }
    Ok(app)
}

/// Opens the app's uninstaller after the user agreed to it. The page only names the app; what
/// is started comes from the registry. Returns what was opened.
#[tauri::command(async)]
pub fn uninstall_application<R: Runtime>(
    app: AppHandle<R>,
    application_id: String,
    confirmed: bool,
) -> Result<Removal, IpcErrorDto> {
    if !confirmed {
        return Err(DomainError::InvalidInput("Confirm this first.".to_string()).into());
    }
    let found = find_app(&app.state::<AppState>(), &application_id)?;
    let is_file = |p: &Path| p.is_file();
    let entries = platform::read_installed_entries();
    let uninstaller = entries_of(&found, &entries)
        .into_iter()
        .filter(|_| found.package_aumid.is_none())
        .find_map(|entry| uninstaller_of(entry, &is_file).map(|u| (entry.clone(), u)));
    let Some((entry, uninstaller)) = uninstaller else {
        let page = settings_page_uri(INSTALLED_APPS_PAGE).ok_or_else(|| {
            DomainError::InternalError("The Windows page is not known.".to_string())
        })?;
        platform::open_settings_page(page)?;
        return Ok(Removal::WindowsSettings);
    };
    {
        let store = app.state::<AppDetailsStore>();
        let mut removing = store
            .removing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if removing.is_some() {
            return Err(DomainError::OperationFailed(
                "Another uninstaller is still open. Finish or close it first.".to_string(),
            )
            .into());
        }
        *removing = Some(application_id.clone());
    }
    let free = |app: &AppHandle<R>| {
        *app.state::<AppDetailsStore>()
            .removing
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    };
    let open = platform::start_uninstaller(uninstaller).inspect_err(|_| free(&app))?;
    std::thread::spawn(move || {
        let is_removed = open.wait(|| {
            !platform::read_installed_entries()
                .iter()
                .any(|e| e.key_name == entry.key_name && e.source == entry.source)
        });
        free(&app);
        let _ = app.emit(
            UNINSTALL_ENDED_EVENT,
            UninstallEndedDto {
                application_id,
                is_removed,
            },
        );
    });
    Ok(Removal::Uninstaller)
}

/// The app whose uninstaller is open, so the page can say so after it was left.
#[tauri::command]
pub fn get_open_uninstaller(store: State<'_, AppDetailsStore>) -> Option<String> {
    store
        .removing
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}
