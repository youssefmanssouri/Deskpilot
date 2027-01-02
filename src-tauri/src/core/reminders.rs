//! When to remind the user about a full drive or a drained battery. No Windows dependencies.

use crate::core::persistence::write_atomic;
use crate::models::DriveMetrics;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

pub const REMINDERS_FILE_NAME: &str = "reminders.json";
/// The choices in Settings, in percent of a drive.
pub const STORAGE_PERCENTS: [u8; 4] = [5, 10, 15, 20];
pub const DEFAULT_STORAGE_PERCENT: u8 = 10;
/// Smaller drives are recovery or start partitions.
const SMALLEST_DRIVE: u64 = 16 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reminder {
    Storage,
    Battery,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Days {
    storage: u32,
    battery: u32,
}

/// The day of the last reminder of each kind, so there is at most one a day.
#[derive(Default)]
pub struct ReminderDays {
    path: OnceLock<PathBuf>,
    days: Mutex<Days>,
}

impl ReminderDays {
    pub fn attach_file(&self, path: PathBuf) {
        if let Some(saved) = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Days>(&raw).ok())
        {
            *self.lock() = saved;
        }
        let _ = self.path.set(path);
    }

    fn lock(&self) -> MutexGuard<'_, Days> {
        self.days.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn is_due(&self, reminder: Reminder, today: u32) -> bool {
        let days = self.lock();
        today
            != match reminder {
                Reminder::Storage => days.storage,
                Reminder::Battery => days.battery,
            }
    }

    pub fn set_done(&self, reminder: Reminder, today: u32) {
        let mut days = self.lock();
        match reminder {
            Reminder::Storage => days.storage = today,
            Reminder::Battery => days.battery = today,
        }
        if let (Some(path), Ok(json)) = (self.path.get(), serde_json::to_string(&*days)) {
            // Not saved only means the user may be told once more.
            let _ = write_atomic(path, &json);
        }
    }
}

/// The drive with the smallest share left, if that is below `percent`.
pub fn fullest_drive(drives: &[DriveMetrics], percent: u8) -> Option<&DriveMetrics> {
    let left = |d: &DriveMetrics| d.available_bytes as f64 / d.total_bytes.max(1) as f64 * 100.0;
    drives
        .iter()
        .filter(|d| d.total_bytes >= SMALLEST_DRIVE)
        .min_by(|a, b| left(a).total_cmp(&left(b)))
        .filter(|d| left(d) < f64::from(percent))
}

/// "8.5 GB", or "8,5 Go" in French.
pub fn format_space(bytes: u64, french: bool) -> String {
    let gigabytes = bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    let digits = usize::from(gigabytes < 10.0);
    let number = format!("{gigabytes:.digits$}");
    if french {
        format!("{} Go", number.replace('.', ","))
    } else {
        format!("{number} GB")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024 * 1024 * 1024;

    fn drive(root: &str, left: u64, total: u64) -> DriveMetrics {
        DriveMetrics {
            root_path: root.to_string(),
            volume_name: String::new(),
            file_system: "NTFS".to_string(),
            total_bytes: total * GB,
            available_bytes: left * GB,
            used_bytes: (total - left) * GB,
            used_percent: 0.0,
        }
    }

    #[test]
    fn finds_the_drive_with_the_least_space() {
        let drives = [
            drive("C:\\", 20, 250),
            drive("D:\\", 15, 1000),
            drive("R:\\", 0, 1),
        ];
        let found = |percent| fullest_drive(&drives, percent).map(|d| d.root_path.as_str());
        assert_eq!(found(10), Some("D:\\"));
        assert_eq!(found(5), Some("D:\\"));
        assert_eq!(fullest_drive(&drives[..1], 5), None);
        assert_eq!(fullest_drive(&drives[2..], 20), None);
    }

    #[test]
    fn writes_space_in_both_languages() {
        assert_eq!(format_space(8 * GB + GB / 2, false), "8.5 GB");
        assert_eq!(format_space(8 * GB + GB / 2, true), "8,5 Go");
        assert_eq!(format_space(254 * GB, false), "254 GB");
    }

    #[test]
    fn reminds_once_a_day_also_after_a_restart() {
        let path = std::env::temp_dir().join(format!("deskpilot-rem-{}.json", std::process::id()));
        let days = ReminderDays::default();
        days.attach_file(path.clone());
        assert!(days.is_due(Reminder::Storage, 50));
        days.set_done(Reminder::Storage, 50);
        let again = ReminderDays::default();
        again.attach_file(path.clone());
        assert!(!again.is_due(Reminder::Storage, 50));
        assert!(again.is_due(Reminder::Battery, 50));
        assert!(again.is_due(Reminder::Storage, 51));
        std::fs::remove_file(path).unwrap();
    }
}
