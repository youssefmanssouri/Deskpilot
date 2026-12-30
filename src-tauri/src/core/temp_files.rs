//! Old files in the user's temporary folder.
//!
//! Only entries that were not changed for a week count, so running programs keep theirs. Links
//! are never followed, so nothing outside the folder is measured or deleted.

use serde::Serialize;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

const MIN_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_DEPTH: usize = 40;

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
pub struct SpaceDto {
    pub bytes: u64,
    pub count: u64,
}

/// What the old files take, as far as it can be read before `deadline`.
pub fn measure_old_files(folder: &Path, now: SystemTime, deadline: Instant) -> SpaceDto {
    let mut space = SpaceDto::default();
    visit(folder, now, deadline, 0, &mut |_, bytes| {
        space.bytes += bytes;
        space.count += 1;
    });
    space
}

/// Deletes the old files and the folders this leaves empty. Files in use stay.
pub fn delete_old_files(folder: &Path, now: SystemTime) -> SpaceDto {
    let mut space = SpaceDto::default();
    let deadline = Instant::now() + Duration::from_secs(5 * 60);
    visit(folder, now, deadline, 0, &mut |path, bytes| {
        if std::fs::remove_file(path).is_ok() {
            space.bytes += bytes;
            space.count += 1;
        }
    });
    remove_empty_folders(folder, now, 0);
    space
}

fn is_old(metadata: &std::fs::Metadata, now: SystemTime) -> bool {
    metadata
        .modified()
        .ok()
        .and_then(|m| now.duration_since(m).ok())
        .is_some_and(|age| age >= MIN_AGE)
}

fn visit(
    folder: &Path,
    now: SystemTime,
    deadline: Instant,
    depth: usize,
    found: &mut dyn FnMut(&Path, u64),
) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if Instant::now() > deadline {
            return;
        }
        // Describes a link itself, not what it leads to.
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.is_dir() {
            if depth < MAX_DEPTH {
                visit(&entry.path(), now, deadline, depth + 1, found);
            }
        } else if metadata.is_file() && is_old(&metadata, now) {
            found(&entry.path(), metadata.len());
        }
    }
}

/// Only folders that are old themselves: emptying a folder makes it new, so those go next time.
fn remove_empty_folders(folder: &Path, now: SystemTime, depth: usize) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.is_dir() && depth < MAX_DEPTH {
            let old = is_old(&metadata, now);
            remove_empty_folders(&entry.path(), now, depth + 1);
            if old {
                // Fails when something is left in it.
                let _ = std::fs::remove_dir(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_old_files_inside_the_folder_go() {
        let dir = std::env::temp_dir().join(format!("deskpilot-temp_files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let temp = dir.join("Temp");
        let inner = temp.join("setup");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::create_dir(temp.join("empty")).unwrap();
        let outside = dir.join("letter.txt");
        std::fs::write(&outside, "keep me").unwrap();
        std::fs::write(temp.join("a.tmp"), "12345").unwrap();
        std::fs::write(inner.join("b.tmp"), "123").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&dir, temp.join("link")).unwrap();

        let soon = Instant::now() + Duration::from_secs(60);
        let now = SystemTime::now();
        assert_eq!(measure_old_files(&temp, now, soon), SpaceDto::default());
        assert_eq!(delete_old_files(&temp, now), SpaceDto::default());
        assert!(inner.join("b.tmp").exists());

        let later = now + MIN_AGE + Duration::from_secs(60);
        let all = SpaceDto { bytes: 8, count: 2 };
        assert_eq!(measure_old_files(&temp, later, soon), all);
        assert_eq!(delete_old_files(&temp, later), all);
        assert!(!inner.join("b.tmp").exists());
        assert!(!temp.join("empty").exists());
        assert!(outside.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
