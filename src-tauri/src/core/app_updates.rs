//! Newer versions of the user's apps, and what the user was already told about. No Windows
//! dependencies.

use crate::core::ApplicationIdentity;
use crate::core::persistence::write_atomic;
use crate::core::winget::WingetAppDto;
use crate::models::DiscoveredApplication;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

pub const UPDATE_NOTICES_FILE_NAME: &str = "update-notices.json";
const MAX_REMEMBERED: usize = 500;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDto {
    /// What winget calls the app.
    pub id: String,
    pub name: String,
    pub version: String,
    /// The same app in DeskPilot's list, if it is there.
    pub application_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdatesDto {
    pub updates: Vec<AppUpdateDto>,
    /// `None` until winget was asked.
    pub checked_at_ms: Option<u64>,
}

/// The last answer of winget.
#[derive(Default)]
pub struct AppUpdatesStore(Mutex<(Vec<WingetAppDto>, Option<u64>)>);

impl AppUpdatesStore {
    fn lock(&self) -> MutexGuard<'_, (Vec<WingetAppDto>, Option<u64>)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn set(&self, updates: Vec<WingetAppDto>, now_ms: u64) {
        *self.lock() = (updates, Some(now_ms));
    }

    /// Called when an app was updated.
    pub fn remove(&self, id: &str) {
        self.lock().0.retain(|u| u.id != id);
    }

    pub fn list(&self) -> Vec<WingetAppDto> {
        self.lock().0.clone()
    }

    pub fn get(&self, apps: &[DiscoveredApplication]) -> AppUpdatesDto {
        let (updates, checked_at_ms) = self.lock().clone();
        AppUpdatesDto {
            updates: match_updates(apps, updates),
            checked_at_ms,
        }
    }
}

/// The name without a version at its end, such as "editor" for "Editor 7.20 (64-bit)".
fn short_name(name: &str) -> String {
    let name = match name.rfind(" (") {
        Some(at) if at > 0 && name.ends_with(')') => &name[..at],
        _ => name,
    };
    let plain = ApplicationIdentity::name_without_details(name, None);
    let version = plain.rsplit(' ').next().unwrap_or_default().to_string();
    ApplicationIdentity::name_without_details(name, Some(&version))
}

/// Finds the app in DeskPilot's list for every update.
pub fn match_updates(
    apps: &[DiscoveredApplication],
    updates: Vec<WingetAppDto>,
) -> Vec<AppUpdateDto> {
    let names: Vec<String> = apps
        .iter()
        .map(|a| ApplicationIdentity::normalize_display_name(&a.display_name))
        .collect();
    let shorts: Vec<String> = apps.iter().map(|a| short_name(&a.display_name)).collect();
    // Two versions of one app have the same short name; then it is not clear which one is meant.
    let only = |list: &[String], name: &str| {
        let mut found = (0..list.len()).filter(|i| list[*i] == name);
        found.next().filter(|_| found.next().is_none())
    };
    updates
        .into_iter()
        .map(|update| {
            let full = ApplicationIdentity::normalize_display_name(&update.name);
            let short = short_name(&update.name);
            let found = names
                .iter()
                .position(|n| *n == full)
                .or_else(|| only(&names, &short))
                .or_else(|| only(&shorts, &short));
            AppUpdateDto {
                application_id: found.map(|i| apps[i].id.clone()),
                id: update.id,
                name: update.name,
                version: update.version,
            }
        })
        .collect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Notices {
    /// DeskPilot version the user was told about.
    deskpilot: Option<String>,
    /// "id version" of the app updates the user was told about.
    apps: Vec<String>,
    /// Day of the last notification about apps.
    apps_day: u32,
}

/// Remembers what was announced, so nothing is said twice.
#[derive(Default)]
pub struct UpdateNotices {
    path: OnceLock<PathBuf>,
    seen: Mutex<Notices>,
}

impl UpdateNotices {
    pub fn attach_file(&self, path: PathBuf) {
        if let Some(saved) = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Notices>(&raw).ok())
        {
            *self.lock() = saved;
        }
        let _ = self.path.set(path);
    }

    fn lock(&self) -> MutexGuard<'_, Notices> {
        self.seen.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn save(&self, seen: &Notices) {
        if let (Some(path), Ok(json)) = (self.path.get(), serde_json::to_string(seen)) {
            // Not saved only means the user may be told once more.
            let _ = write_atomic(path, &json);
        }
    }

    /// True the first time it is asked about a version of DeskPilot.
    pub fn is_new_version(&self, version: &str) -> bool {
        let mut seen = self.lock();
        if seen.deskpilot.as_deref() == Some(version) {
            return false;
        }
        seen.deskpilot = Some(version.to_string());
        self.save(&seen);
        true
    }

    /// True when there is an update the user doesn't know about, at most once a day.
    pub fn has_news(&self, updates: &[WingetAppDto], today: u32) -> bool {
        let mut seen = self.lock();
        let all: Vec<String> = updates
            .iter()
            .map(|u| format!("{} {}", u.id, u.version))
            .take(MAX_REMEMBERED)
            .collect();
        if seen.apps_day == today || all.iter().all(|u| seen.apps.contains(u)) {
            return false;
        }
        seen.apps = all;
        seen.apps_day = today;
        self.save(&seen);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AvailabilityState, DiscoverySource};

    fn app(name: &str) -> DiscoveredApplication {
        DiscoveredApplication {
            id: format!("id of {name}"),
            display_name: name.to_string(),
            publisher: None,
            version: None,
            sources: vec![DiscoverySource::TestFixture],
            install_location: None,
            target_path: None,
            availability: AvailabilityState::Available,
            discovered_at: 0,
            package_aumid: None,
            shortcut: None,
            icon_path: None,
        }
    }

    fn update(name: &str, version: &str) -> WingetAppDto {
        WingetAppDto {
            id: format!("Acme.{}", name.replace(' ', "")),
            name: name.to_string(),
            publisher: "Acme".to_string(),
            version: version.to_string(),
        }
    }

    #[test]
    fn finds_apps_whose_name_has_a_version() {
        let apps = ["Node.js", "WinRAR", "Ollama", "Notepad++", "PostgreSQL 18"].map(app);
        let found = |name: &str| {
            match_updates(&apps, vec![update(name, "9")])[0]
                .application_id
                .clone()
        };
        assert_eq!(found("Node.js").as_deref(), Some("id of Node.js"));
        assert_eq!(
            found("WinRAR 7.20 (64-bit)").as_deref(),
            Some("id of WinRAR")
        );
        assert_eq!(
            found("Ollama version 0.40.25").as_deref(),
            Some("id of Ollama")
        );
        assert_eq!(
            found("Notepad++ (64-bit x64)").as_deref(),
            Some("id of Notepad++")
        );
        assert_eq!(
            found("PostgreSQL 18").as_deref(),
            Some("id of PostgreSQL 18")
        );
        assert_eq!(found("Something else"), None);

        let apps = ["Python 3.11.9 (64-bit)", "Python 3.12.4 (64-bit)"].map(app);
        assert_eq!(
            match_updates(&apps, vec![update("Python 3", "9")])[0].application_id,
            None
        );
    }

    #[test]
    fn an_updated_app_leaves_the_list() {
        let store = AppUpdatesStore::default();
        assert_eq!(store.get(&[]), AppUpdatesDto::default());
        store.set(vec![update("One", "2"), update("Two", "3")], 5);
        store.remove("Acme.One");
        let left = store.get(&[]);
        assert_eq!(left.checked_at_ms, Some(5));
        assert_eq!(left.updates.len(), 1);
        assert_eq!(left.updates[0].name, "Two");
    }

    #[test]
    fn tells_about_a_version_once() {
        let notices = UpdateNotices::default();
        assert!(notices.is_new_version("0.15.0"));
        assert!(!notices.is_new_version("0.15.0"));
        assert!(notices.is_new_version("0.16.0"));
    }

    #[test]
    fn tells_about_apps_once_a_day_and_only_about_something_new() {
        let notices = UpdateNotices::default();
        assert!(!notices.has_news(&[], 10));
        assert!(notices.has_news(&[update("One", "2")], 10));
        assert!(!notices.has_news(&[update("One", "3")], 10));
        assert!(notices.has_news(&[update("One", "3")], 11));
        assert!(!notices.has_news(&[update("One", "3")], 12));
        assert!(notices.has_news(&[update("One", "3"), update("Two", "1")], 12));
    }

    #[test]
    fn remembers_what_it_said_after_a_restart() {
        let path =
            std::env::temp_dir().join(format!("deskpilot-notices-{}.json", std::process::id()));
        let notices = UpdateNotices::default();
        notices.attach_file(path.clone());
        assert!(notices.is_new_version("0.15.0"));
        let again = UpdateNotices::default();
        again.attach_file(path.clone());
        assert!(!again.is_new_version("0.15.0"));
        std::fs::remove_file(path).unwrap();
    }
}
