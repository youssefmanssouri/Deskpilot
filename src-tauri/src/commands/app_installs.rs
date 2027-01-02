//! Installs and updates apps with winget, and the small window that shows how far it is. winget
//! uses the internet: it runs when the user asks for it, and to look for updates every few hours
//! (see `app_alerts`) unless that is switched off.

use crate::commands::app_alerts::{APP_UPDATES_CHANGED_EVENT, refresh_app_updates};
use crate::commands::launcher_tools::switched_off;
use crate::commands::settings::{SettingsDto, notify};
use crate::commands::timers::move_to_corner;
use crate::core::app_updates::AppUpdatesStore;
use crate::core::settings::SettingsStore;
use crate::core::winget::{WingetAppDto, WingetStore, check_words, parse_search};
use crate::error::{DomainError, IpcErrorDto};
use serde::Serialize;
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const INSTALL_WINDOW_LABEL: &str = "install";
pub const INSTALL_CHANGED_EVENT: &str = "deskpilot://install-changed";
const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 176.0;
const MAX_AT_ONCE: usize = 100;

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallJobDto {
    pub name: String,
    pub is_update: bool,
    /// Which app of `total` this is, from 1.
    pub index: usize,
    pub total: usize,
    /// How much is downloaded; `None` while there is nothing to count.
    pub percent: Option<u8>,
    pub is_done: bool,
    /// Names that didn't work.
    pub failed: Vec<String>,
    pub message: Option<String>,
}

/// The current or last job.
#[derive(Default)]
pub struct InstallStore(Mutex<Option<InstallJobDto>>);

impl InstallStore {
    fn lock(&self) -> MutexGuard<'_, Option<InstallJobDto>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn check_enabled(settings: &SettingsStore) -> Result<(), DomainError> {
    if settings.get()?.app_installs {
        Ok(())
    } else {
        Err(switched_off())
    }
}

#[tauri::command(async)]
pub fn search_installable(
    settings: State<'_, SettingsStore>,
    known: State<'_, WingetStore>,
    words: String,
) -> Result<Vec<WingetAppDto>, IpcErrorDto> {
    check_enabled(&settings)?;
    let words = check_words(&words)?;
    let output = crate::platform::winget_list(&["search", "--query", words, "--source", "winget"])?;
    let apps = parse_search(&output, words);
    known.remember(&apps);
    Ok(apps)
}

#[tauri::command(async)]
pub fn list_app_updates<R: Runtime>(app: AppHandle<R>) -> Result<Vec<WingetAppDto>, IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    Ok(refresh_app_updates(&app)?)
}

#[tauri::command]
pub fn get_install_job(jobs: State<'_, InstallStore>) -> Option<InstallJobDto> {
    jobs.lock().clone()
}

fn change<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut InstallJobDto)) {
    let jobs = app.state::<InstallStore>();
    let mut current = jobs.lock();
    let Some(job) = current.as_mut() else { return };
    let before = job.clone();
    change(job);
    if *job != before {
        let _ = app.emit(INSTALL_CHANGED_EVENT, &*job);
    }
}

/// Starts installing apps found before. Their licences are accepted, which the user was told.
#[tauri::command(async)]
pub fn install_apps<R: Runtime>(
    app: AppHandle<R>,
    ids: Vec<String>,
    is_update: bool,
    confirmed: bool,
) -> Result<(), IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    if !confirmed || ids.is_empty() || ids.len() > MAX_AT_ONCE {
        return Err(DomainError::InvalidInput("Confirm this first.".to_string()).into());
    }
    let known = app.state::<WingetStore>();
    let apps = ids
        .into_iter()
        .map(|id| known.name_of(&id).map(|name| (id, name)))
        .collect::<Result<Vec<_>, _>>()?;
    {
        let jobs = app.state::<InstallStore>();
        let mut job = jobs.lock();
        if job.as_ref().is_some_and(|j| !j.is_done) {
            return Err(DomainError::OperationFailed(
                "Another app is still being installed. Try again when it is done.".to_string(),
            )
            .into());
        }
        *job = Some(InstallJobDto {
            name: apps[0].1.clone(),
            is_update,
            index: 1,
            total: apps.len(),
            ..Default::default()
        });
    }
    show_window(&app);
    std::thread::spawn(move || {
        for (i, (id, name)) in apps.into_iter().enumerate() {
            change(&app, |job| {
                job.name.clone_from(&name);
                job.index = i + 1;
                job.percent = None;
            });
            let result = crate::platform::winget_install(&id, is_update, |percent| {
                change(&app, |job| job.percent = (percent < 100).then_some(percent));
            });
            if let Err(err) = result {
                change(&app, |job| {
                    job.failed.push(name);
                    job.message = Some(err.to_string());
                });
            } else if is_update {
                app.state::<AppUpdatesStore>().remove(&id);
                let _ = app.emit(APP_UPDATES_CHANGED_EVENT, ());
            }
        }
        change(&app, |job| {
            job.percent = None;
            job.is_done = true;
        });
        // Shown again if it was hidden meanwhile.
        show_window(&app);
    });
    Ok(())
}

fn show_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(INSTALL_WINDOW_LABEL) {
        let _ = app.emit(
            INSTALL_CHANGED_EVENT,
            app.state::<InstallStore>().lock().clone(),
        );
        let _ = window.show();
        return;
    }
    // Does not take the keyboard away from what the user is doing.
    let window = WebviewWindowBuilder::new(
        app,
        INSTALL_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=install".into()),
    )
    .title("DeskPilot Install")
    .inner_size(WIDTH, HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build();
    match window {
        Ok(window) => {
            let _ = move_to_corner(&window);
            let _ = window.show();
        }
        Err(err) => eprintln!("[DeskPilot] The install window could not be shown: {err}"),
    }
}

/// Closes the window. Installing goes on, and the window comes back when it is done.
#[tauri::command(async)]
pub fn close_install_window<R: Runtime>(window: WebviewWindow<R>) -> Result<(), IpcErrorDto> {
    if let Some(window) = window.get_webview_window(INSTALL_WINDOW_LABEL) {
        window.destroy().map_err(|_| {
            DomainError::OperationFailed("The window couldn't be closed.".to_string())
        })?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_app_installs<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.app_installs = enabled)?;
    notify(&app)
}
