//! Counts how long each app is in front ("Screen time") and answers the Apps page.

use crate::commands::settings::{SettingsDto, notify};
use crate::core::installed_apps::app_of_program;
use crate::core::screen_time::{ScreenTimeDto, ScreenTimeStore};
use crate::core::settings::SettingsStore;
use crate::error::IpcErrorDto;
use crate::models::DiscoveredApplication;
use crate::platform::{self, FrontApp};
use crate::state::AppState;
use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime, State};

const LOOK_EVERY: Duration = Duration::from_secs(5);
/// After sleep the clock jumps ahead. Nobody used the app in between.
const LONGEST_STEP: Duration = Duration::from_secs(10);
const SAVE_EVERY: Duration = Duration::from_secs(60);
/// Programs that are remembered before starting over; a bound for a PC that runs for months.
const MAX_KNOWN: usize = 2000;

/// Explorer is the desktop, the taskbar and every folder. Shortcuts that open something through it
/// have other names, so its time belongs to none of them.
fn is_explorer(program: &str) -> bool {
    Path::new(program)
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("explorer.exe"))
}

/// The app in the list that is in front.
pub(super) fn find_app(apps: &[DiscoveredApplication], front: &FrontApp) -> Option<String> {
    let packaged = front.aumid.as_deref().and_then(|aumid| {
        let family = aumid.split('!').next();
        let has = |test: &dyn Fn(&str) -> bool| {
            apps.iter()
                .find(|a| a.package_aumid.as_deref().is_some_and(test))
        };
        has(&|a| a.eq_ignore_ascii_case(aumid)).or_else(|| has(&|a| a.split('!').next() == family))
    });
    packaged
        .or_else(|| {
            let is_app = !is_explorer(&front.program);
            is_app
                .then(|| app_of_program(apps, Path::new(&front.program)))
                .flatten()
        })
        .map(|app| app.id.clone())
}

/// Finds the app in the list behind a program, and remembers it until the list changes.
#[derive(Default)]
pub(super) struct AppFinder {
    known: HashMap<FrontApp, Option<String>>,
    generation: u64,
}

impl AppFinder {
    pub(super) fn find(&mut self, state: &AppState, program: FrontApp) -> Option<String> {
        if state.catalog_generation() != self.generation || self.known.len() > MAX_KNOWN {
            self.generation = state.catalog_generation();
            self.known.clear();
        }
        self.known
            .entry(program)
            .or_insert_with_key(|program| {
                let (_, apps) = state.catalog_snapshot().ok()?;
                find_app(&apps, program)
            })
            .clone()
    }
}

/// Runs as long as DeskPilot does, also in the tray.
pub fn watch_screen_time<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        let mut finder = AppFinder::default();
        let mut last_look = Instant::now();
        let mut last_save = Instant::now();
        loop {
            std::thread::sleep(LOOK_EVERY);
            let step = last_look.elapsed().min(LONGEST_STEP);
            last_look = Instant::now();
            let store = app.state::<ScreenTimeStore>();
            if !store.is_enabled() {
                continue;
            }
            if last_save.elapsed() >= SAVE_EVERY {
                last_save = Instant::now();
                let _ = store.save();
            }
            if platform::is_user_away() {
                continue;
            }
            let Some(front) = platform::app_in_front() else {
                continue;
            };
            if let Some(id) = finder.find(&app.state::<AppState>(), front) {
                store.add(
                    platform::local_day(),
                    &id,
                    step.as_secs_f64().round() as u32,
                );
            }
        }
    });
}

/// Seconds per app for the last seven days. Empty while this is off.
#[tauri::command]
pub fn get_screen_time(store: State<'_, ScreenTimeStore>) -> ScreenTimeDto {
    ScreenTimeDto {
        is_enabled: store.is_enabled(),
        apps: store.week(platform::local_day()),
    }
}

/// Turning it off also deletes what was counted, as the Settings page says.
#[tauri::command]
pub fn set_screen_time<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.screen_time = enabled)?;
    let store = app.state::<ScreenTimeStore>();
    store.set_enabled(enabled);
    if !enabled {
        store.clear()?;
    }
    notify(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AvailabilityState, DiscoverySource};

    fn store_app(id: &str, aumid: &str) -> DiscoveredApplication {
        DiscoveredApplication {
            id: id.to_string(),
            display_name: id.to_string(),
            publisher: None,
            version: None,
            sources: vec![DiscoverySource::TestFixture],
            install_location: None,
            target_path: None,
            availability: AvailabilityState::Available,
            discovered_at: 0,
            package_aumid: Some(aumid.to_string()),
            shortcut: None,
            icon_path: None,
        }
    }

    #[test]
    fn explorer_is_no_app_in_the_list() {
        assert!(is_explorer(r"C:\Windows\Explorer.EXE"));
        assert!(!is_explorer(r"C:\Program Files\7-Zip\7zFM.exe"));
    }

    #[test]
    fn finds_store_apps_by_their_id() {
        let apps = [
            store_app("mail", "Suite_abc!Mail"),
            store_app("calendar", "Suite_abc!Calendar"),
        ];
        let find = |aumid: Option<&str>| {
            find_app(
                &apps,
                &FrontApp {
                    program: r"C:\Program Files\WindowsApps\Suite_1\app.exe".to_string(),
                    aumid: aumid.map(str::to_string),
                },
            )
        };
        assert_eq!(
            find(Some("Suite_abc!Calendar")).as_deref(),
            Some("calendar")
        );
        assert_eq!(find(Some("Suite_abc!Helper")).as_deref(), Some("mail"));
        assert_eq!(find(Some("Other_abc!App")), None);
        assert_eq!(find(None), None);
    }
}
