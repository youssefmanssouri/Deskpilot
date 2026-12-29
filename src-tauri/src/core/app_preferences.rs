//! What the user chose for individual apps: pinned, hidden, and a short search alias.
//!
//! - Stores the opaque application id, its display name and those choices. Never paths or
//!   arguments. One JSON file in DeskPilot's app-data folder; nothing leaves the machine.
//! - The file is treated as untrusted on load: every entry is re-validated, and a missing or
//!   corrupt file yields no preferences instead of an error.
//! - No Tauri or Windows dependencies, so it is unit-testable on any platform.

use crate::core::launch_history::sanitize_display_name;
use crate::core::persistence::write_atomic;
use crate::error::DomainError;
use crate::security::InputGuard;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// File name inside the app-data directory.
pub const APP_PREFERENCES_FILE_NAME: &str = "app-preferences.json";

/// Maximum number of pinned apps, so they stay a quick choice.
pub const MAX_PINNED_APPS: usize = 12;

/// Maximum length of an alias, in characters.
pub const MAX_ALIAS_CHARS: usize = 20;

/// Upper bound on stored entries; only guards against unbounded growth.
const MAX_ENTRIES: usize = 1000;

const FORMAT_VERSION: u32 = 1;

/// Choices for one app, as stored on disk and sent over IPC. Pinned apps keep list order.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppPreference {
    pub application_id: String,
    pub display_name: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub hidden: bool,
    /// Lower-case word that finds this app first in search.
    #[serde(default)]
    pub alias: Option<String>,
}

impl AppPreference {
    fn is_default(&self) -> bool {
        !self.pinned && !self.hidden && self.alias.is_none()
    }
}

/// One change to an app's preferences.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreferenceChange {
    Pinned(bool),
    Hidden(bool),
    /// `None` or blank removes the alias.
    Alias(Option<String>),
}

#[derive(Debug, Serialize, Deserialize)]
struct PreferencesFile {
    version: u32,
    apps: Vec<AppPreference>,
}

/// Validates an alias and returns its stored form (trimmed, lower case).
pub fn normalize_alias(raw: &str) -> Result<String, DomainError> {
    let alias = raw.trim().to_lowercase();
    if alias.is_empty() || alias.chars().count() > MAX_ALIAS_CHARS {
        return Err(DomainError::InvalidInput(format!(
            "Use 1 to {MAX_ALIAS_CHARS} characters for an alias."
        )));
    }
    if !alias
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '+' | '#'))
    {
        return Err(DomainError::InvalidInput(
            "An alias can use letters, digits and - _ . + # only.".to_string(),
        ));
    }
    Ok(alias)
}

/// Normalizes a list read from disk: drops invalid entries, duplicates and conflicting values.
fn sanitize(apps: Vec<AppPreference>) -> Vec<AppPreference> {
    let mut out: Vec<AppPreference> = Vec::new();
    for app in apps.into_iter().take(MAX_ENTRIES) {
        if InputGuard::validate_application_id(&app.application_id).is_err()
            || out.iter().any(|a| a.application_id == app.application_id)
        {
            continue;
        }
        let Some(display_name) = sanitize_display_name(&app.display_name) else {
            continue;
        };
        let alias = app
            .alias
            .and_then(|a| normalize_alias(&a).ok())
            .filter(|a| !out.iter().any(|o| o.alias.as_ref() == Some(a)));
        let pins = out.iter().filter(|a| a.pinned).count();
        let clean = AppPreference {
            application_id: app.application_id,
            display_name,
            pinned: app.pinned && !app.hidden && pins < MAX_PINNED_APPS,
            hidden: app.hidden,
            alias,
        };
        if !clean.is_default() {
            out.push(clean);
        }
    }
    out
}

/// Applies one change and returns the new list; `apps` is untouched when it is refused.
/// Hiding an app unpins it and pinning unhides it, so the two can never contradict.
fn apply(
    apps: &[AppPreference],
    application_id: &str,
    display_name: &str,
    change: PreferenceChange,
) -> Result<Vec<AppPreference>, DomainError> {
    let mut out = apps.to_vec();
    let index = out.iter().position(|a| a.application_id == application_id);
    let mut app = match index {
        Some(i) => out[i].clone(),
        None => AppPreference {
            application_id: application_id.to_string(),
            ..Default::default()
        },
    };
    app.display_name = display_name.to_string();

    let mut move_to_end = false;
    match change {
        PreferenceChange::Pinned(true) if !app.pinned => {
            if out.iter().filter(|a| a.pinned).count() >= MAX_PINNED_APPS {
                return Err(DomainError::InvalidInput(format!(
                    "You can pin up to {MAX_PINNED_APPS} apps. Unpin one first."
                )));
            }
            app.pinned = true;
            app.hidden = false;
            move_to_end = true;
        }
        PreferenceChange::Pinned(pinned) => app.pinned = pinned,
        PreferenceChange::Hidden(hidden) => {
            app.hidden = hidden;
            app.pinned &= !hidden;
        }
        PreferenceChange::Alias(raw) => {
            let raw = raw.unwrap_or_default();
            app.alias = if raw.trim().is_empty() {
                None
            } else {
                let alias = normalize_alias(&raw)?;
                if let Some(owner) = out.iter().find(|a| {
                    a.application_id != application_id && a.alias.as_ref() == Some(&alias)
                }) {
                    return Err(DomainError::InvalidInput(format!(
                        "\"{alias}\" is already the alias of {}.",
                        owner.display_name
                    )));
                }
                Some(alias)
            };
        }
    }

    match index {
        Some(i) if app.is_default() || move_to_end => {
            out.remove(i);
            if move_to_end {
                out.push(app);
            }
        }
        Some(i) => out[i] = app,
        None if app.is_default() => {}
        None if out.len() >= MAX_ENTRIES => {
            return Err(DomainError::InvalidInput(
                "Too many apps have been customized.".to_string(),
            ));
        }
        None => out.push(app),
    }
    Ok(out)
}

/// Thread-safe preferences with optional file persistence. Registered in memory when the app is
/// built, then attached to its file in `setup`, like the launch history.
#[derive(Debug, Default)]
pub struct AppPreferencesStore {
    path: OnceLock<PathBuf>,
    apps: Mutex<Vec<AppPreference>>,
}

impl AppPreferencesStore {
    pub fn in_memory() -> Self {
        Self::default()
    }

    /// Loads the file and saves later changes to it. Can only be done once.
    pub fn attach_file(&self, path: PathBuf) -> Result<(), DomainError> {
        let mut guard = self.lock()?;
        let loaded = read_file(&path).unwrap_or_default();
        self.path.set(path).map_err(|_| {
            DomainError::InvalidInput("App preferences are already attached to a file.".to_string())
        })?;
        *guard = loaded;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<AppPreference>, DomainError> {
        Ok(self.lock()?.clone())
    }

    /// Applies and saves one change, returning the new list.
    ///
    /// `catalog_name` is the app's name in the current catalog, or `None` when it is no longer
    /// installed; then only an app that already has preferences can be changed.
    pub fn change(
        &self,
        application_id: &str,
        catalog_name: Option<&str>,
        change: PreferenceChange,
    ) -> Result<Vec<AppPreference>, DomainError> {
        InputGuard::validate_application_id(application_id)?;
        let mut guard = self.lock()?;
        let name = catalog_name
            .and_then(sanitize_display_name)
            .or_else(|| {
                guard
                    .iter()
                    .find(|a| a.application_id == application_id)
                    .map(|a| a.display_name.clone())
            })
            .ok_or_else(|| {
                DomainError::NotFound("Application not found in current catalog.".to_string())
            })?;
        let updated = apply(&guard, application_id, &name, change)?;
        self.persist(&updated)?;
        guard.clone_from(&updated);
        Ok(updated)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Vec<AppPreference>>, DomainError> {
        self.apps
            .lock()
            .map_err(|_| DomainError::InternalError("App preferences lock poisoned".to_string()))
    }

    fn persist(&self, apps: &[AppPreference]) -> Result<(), DomainError> {
        let Some(path) = self.path.get() else {
            return Ok(());
        };
        let failed = || DomainError::OperationFailed("Could not save app preferences.".to_string());
        let json = serde_json::to_string_pretty(&PreferencesFile {
            version: FORMAT_VERSION,
            apps: apps.to_vec(),
        })
        .map_err(|_| failed())?;
        write_atomic(path, &json).map_err(|_| failed())
    }
}

fn read_file(path: &Path) -> Option<Vec<AppPreference>> {
    let raw = std::fs::read_to_string(path).ok()?;
    let file: PreferencesFile = serde_json::from_str(&raw).ok()?;
    (file.version == FORMAT_VERSION).then(|| sanitize(file.apps))
}

#[cfg(test)]
mod tests {
    use super::*;
    use PreferenceChange::{Alias, Hidden, Pinned};

    fn id(n: usize) -> String {
        format!("app_{n:032x}")
    }

    fn change(store: &AppPreferencesStore, n: usize, change: PreferenceChange) {
        store
            .change(&id(n), Some(&format!("App {n}")), change)
            .unwrap();
    }

    fn alias(text: &str) -> PreferenceChange {
        Alias(Some(text.to_string()))
    }

    #[test]
    fn pins_keep_the_order_they_were_added_and_are_limited() {
        let store = AppPreferencesStore::in_memory();
        change(&store, 1, alias("one"));
        change(&store, 2, Pinned(true));
        change(&store, 1, Pinned(true));
        change(&store, 2, Pinned(true)); // Already pinned: keeps its place.
        let pinned: Vec<_> = store
            .list()
            .unwrap()
            .into_iter()
            .map(|a| a.application_id)
            .collect();
        assert_eq!(pinned, vec![id(2), id(1)]);

        for n in 3..=MAX_PINNED_APPS {
            change(&store, n, Pinned(true));
        }
        assert!(store.change(&id(99), Some("Extra"), Pinned(true)).is_err());
        change(&store, 2, Pinned(false));
        assert!(store.change(&id(99), Some("Extra"), Pinned(true)).is_ok());
    }

    #[test]
    fn hiding_unpins_and_pinning_unhides() {
        let store = AppPreferencesStore::in_memory();
        change(&store, 1, Pinned(true));
        change(&store, 1, Hidden(true));
        let app = store.list().unwrap().remove(0);
        assert!(app.hidden && !app.pinned);
        change(&store, 1, Pinned(true));
        let app = store.list().unwrap().remove(0);
        assert!(app.pinned && !app.hidden);
        change(&store, 1, Pinned(false));
        assert!(store.list().unwrap().is_empty(), "defaults are not stored");
    }

    #[test]
    fn aliases_are_normalized_unique_and_removable() {
        let store = AppPreferencesStore::in_memory();
        change(&store, 1, alias(" PS "));
        assert_eq!(store.list().unwrap()[0].alias.as_deref(), Some("ps"));
        change(&store, 1, alias("ps")); // Same app, same alias.

        let taken = store.change(&id(2), Some("PowerShell"), alias("Ps"));
        assert!(taken.unwrap_err().to_string().contains("App 1"));
        for bad in ["two words", "a\u{7}b", &"x".repeat(MAX_ALIAS_CHARS + 1)] {
            assert!(store.change(&id(2), Some("B"), alias(bad)).is_err());
        }
        change(&store, 1, alias("  "));
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn only_known_apps_can_be_changed() {
        let store = AppPreferencesStore::in_memory();
        assert!(
            store
                .change("C:\\evil.exe", Some("x"), Pinned(true))
                .is_err()
        );
        assert!(store.change(&id(1), None, Pinned(true)).is_err());
        change(&store, 1, Pinned(true));
        // Uninstalled since: it can still be unpinned.
        assert!(
            store
                .change(&id(1), None, Pinned(false))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn saves_reloads_and_sanitizes_the_file() {
        let dir = std::env::temp_dir().join(format!("deskpilot-prefs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(APP_PREFERENCES_FILE_NAME);
        let load = || {
            let store = AppPreferencesStore::in_memory();
            store.attach_file(path.clone()).unwrap();
            store
        };

        let store = load();
        change(&store, 1, Pinned(true));
        change(&store, 2, Hidden(true));
        assert!(store.attach_file(path.clone()).is_err());
        assert_eq!(load().list().unwrap(), store.list().unwrap());

        let raw = format!(
            r#"{{"version":1,"apps":[
                {{"applicationId":"../x","displayName":"Bad","pinned":true}},
                {{"applicationId":"{a}","displayName":"A","pinned":true,"hidden":true,"alias":"x"}},
                {{"applicationId":"{b}","displayName":"B","alias":"X"}},
                {{"applicationId":"{a}","displayName":"Again","pinned":true}}]}}"#,
            a = id(1),
            b = id(2)
        );
        std::fs::write(&path, raw).unwrap();
        let apps = load().list().unwrap();
        assert_eq!(apps.len(), 1);
        assert!(apps[0].hidden && !apps[0].pinned);

        std::fs::write(&path, "{ broken").unwrap();
        assert!(load().list().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
