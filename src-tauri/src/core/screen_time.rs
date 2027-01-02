//! How long each app was in front, for the last seven days ("Screen time").
//!
//! Stores only the app's opaque id and a number of seconds per day, in one file on this PC.
//! Never window titles, file names, paths or what was done in the app. The file is treated as
//! untrusted: anything invalid in it is dropped.

use crate::core::persistence::write_atomic;
use crate::error::DomainError;
use crate::security::InputGuard;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

pub const SCREEN_TIME_FILE_NAME: &str = "screen-time.json";
pub const WEEK_DAYS: usize = 7;
const FORMAT_VERSION: u32 = 1;
const DAY_SECONDS: u32 = 24 * 60 * 60;
/// More apps than anyone uses in a day; a bound against a damaged file.
const MAX_APPS_PER_DAY: usize = 500;

/// Seconds per app, by day. A day is the number of days since 1970 on the user's clock.
type Days = BTreeMap<u32, BTreeMap<String, u32>>;

#[derive(Serialize, Deserialize)]
struct ScreenTimeFile {
    version: u32,
    days: Days,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppScreenTimeDto {
    pub application_id: String,
    /// One number per day, the last one is today.
    pub seconds: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenTimeDto {
    pub is_enabled: bool,
    pub apps: Vec<AppScreenTimeDto>,
}

pub struct ScreenTimeStore {
    path: OnceLock<PathBuf>,
    days: Mutex<Days>,
    enabled: AtomicBool,
    unsaved: AtomicBool,
}

/// The days from a week before `today` up to `today`.
fn is_in_week(day: u32, today: u32) -> bool {
    day <= today && today - day < WEEK_DAYS as u32
}

fn clean(days: Days) -> Days {
    days.into_iter()
        .rev()
        .take(WEEK_DAYS)
        .map(|(day, apps)| {
            let apps = apps
                .into_iter()
                .filter(|(id, _)| InputGuard::validate_application_id(id).is_ok())
                .take(MAX_APPS_PER_DAY)
                .map(|(id, seconds)| (id, seconds.min(DAY_SECONDS)))
                .collect();
            (day, apps)
        })
        .collect()
}

impl ScreenTimeStore {
    pub fn in_memory() -> Self {
        Self {
            path: OnceLock::new(),
            days: Mutex::new(Days::new()),
            enabled: AtomicBool::new(true),
            unsaved: AtomicBool::new(false),
        }
    }

    /// Loads what was counted before. A missing or damaged file is the same as an empty one.
    pub fn attach_file(&self, path: PathBuf) {
        let saved = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<ScreenTimeFile>(&raw).ok())
            .filter(|file| file.version == FORMAT_VERSION);
        if let Some(file) = saved {
            *self.lock() = clean(file.days);
        }
        let _ = self.path.set(path);
    }

    fn lock(&self) -> MutexGuard<'_, Days> {
        self.days.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    /// Adds time to an app. Does nothing while this is switched off.
    pub fn add(&self, today: u32, application_id: &str, seconds: u32) {
        if !self.is_enabled()
            || seconds == 0
            || InputGuard::validate_application_id(application_id).is_err()
        {
            return;
        }
        let mut days = self.lock();
        days.retain(|day, _| is_in_week(*day, today));
        let apps = days.entry(today).or_default();
        if apps.len() >= MAX_APPS_PER_DAY && !apps.contains_key(application_id) {
            return;
        }
        let total = apps.entry(application_id.to_string()).or_default();
        *total = total.saturating_add(seconds).min(DAY_SECONDS);
        self.unsaved.store(true, Ordering::Relaxed);
    }

    /// Time per app for the week that ends today.
    pub fn week(&self, today: u32) -> Vec<AppScreenTimeDto> {
        let mut apps: BTreeMap<String, Vec<u32>> = BTreeMap::new();
        for (day, used) in self
            .lock()
            .iter()
            .filter(|(day, _)| is_in_week(**day, today))
        {
            let index = WEEK_DAYS - 1 - (today - day) as usize;
            for (id, seconds) in used {
                apps.entry(id.clone()).or_insert_with(|| vec![0; WEEK_DAYS])[index] = *seconds;
            }
        }
        apps.into_iter()
            .map(|(application_id, seconds)| AppScreenTimeDto {
                application_id,
                seconds,
            })
            .collect()
    }

    /// Writes what was counted since the last time.
    pub fn save(&self) -> Result<(), DomainError> {
        if !self.unsaved.swap(false, Ordering::Relaxed) {
            return Ok(());
        }
        self.write(&self.lock())
    }

    pub fn clear(&self) -> Result<(), DomainError> {
        let mut days = self.lock();
        days.clear();
        self.unsaved.store(false, Ordering::Relaxed);
        self.write(&days)
    }

    fn write(&self, days: &Days) -> Result<(), DomainError> {
        let Some(path) = self.path.get() else {
            return Ok(());
        };
        let failed = || DomainError::OperationFailed("Screen time could not be saved.".to_string());
        let file = ScreenTimeFile {
            version: FORMAT_VERSION,
            days: days.clone(),
        };
        let json = serde_json::to_string(&file).map_err(|_| failed())?;
        write_atomic(path, &json).map_err(|_| failed())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "app_0000000000000000000000000000000a";
    const B: &str = "app_0000000000000000000000000000000b";

    fn temp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("deskpilot-{name}-{}.json", std::process::id()))
    }

    #[test]
    fn adds_up_a_week_and_drops_older_days() {
        let store = ScreenTimeStore::in_memory();
        store.add(100, A, 60);
        store.add(106, A, 30);
        store.add(106, A, 30);
        store.add(106, B, 5);
        assert_eq!(
            store.week(106),
            [
                AppScreenTimeDto {
                    application_id: A.to_string(),
                    seconds: vec![60, 0, 0, 0, 0, 0, 60]
                },
                AppScreenTimeDto {
                    application_id: B.to_string(),
                    seconds: vec![0, 0, 0, 0, 0, 0, 5]
                },
            ]
        );
        store.add(107, B, 1);
        assert_eq!(store.week(107)[0].seconds, [0, 0, 0, 0, 0, 60, 0]);
    }

    #[test]
    fn a_day_never_has_more_than_a_day() {
        let store = ScreenTimeStore::in_memory();
        store.add(1, A, u32::MAX);
        store.add(1, A, 10);
        assert_eq!(store.week(1)[0].seconds[6], DAY_SECONDS);
    }

    #[test]
    fn counts_nothing_while_off_or_for_an_unknown_id() {
        let store = ScreenTimeStore::in_memory();
        store.add(1, "chrome.exe", 10);
        store.set_enabled(false);
        store.add(1, A, 10);
        assert!(store.week(1).is_empty());
    }

    #[test]
    fn is_kept_in_a_file_until_it_is_cleared() {
        let path = temp("screen-time");
        let store = ScreenTimeStore::in_memory();
        store.attach_file(path.clone());
        store.add(50, A, 90);
        store.save().unwrap();
        let again = ScreenTimeStore::in_memory();
        again.attach_file(path.clone());
        assert_eq!(again.week(50), store.week(50));
        again.clear().unwrap();
        let empty = ScreenTimeStore::in_memory();
        empty.attach_file(path.clone());
        assert!(empty.week(50).is_empty());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_damaged_file_loses_only_what_is_wrong() {
        let path = temp("screen-time-bad");
        std::fs::write(
            &path,
            format!(r#"{{"version":1,"days":{{"50":{{"{A}":4000000000,"C:\\x.exe":9}}}}}}"#),
        )
        .unwrap();
        let store = ScreenTimeStore::in_memory();
        store.attach_file(path.clone());
        assert_eq!(store.week(50).len(), 1);
        assert_eq!(store.week(50)[0].seconds[6], DAY_SECONDS);
        std::fs::write(&path, "not json").unwrap();
        let store = ScreenTimeStore::in_memory();
        store.attach_file(path.clone());
        assert!(store.week(50).is_empty());
        std::fs::remove_file(path).unwrap();
    }
}
