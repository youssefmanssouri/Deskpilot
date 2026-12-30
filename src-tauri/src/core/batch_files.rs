//! Renaming, converting and resizing several files at once: which new names they get, and doing
//! it so that no file is ever overwritten and everything can be undone.
//!
//! Renamed files keep their place and content. Converted and resized pictures are new files next
//! to the originals, which stay as they are.

use crate::core::file_preview::{extension_of, is_picture};
use crate::core::pictures::PictureFormat;
use crate::error::DomainError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const MAX_FILES: usize = 500;
const MAX_NAME_CHARS: usize = 100;
const WIDTHS: [u32; 4] = [3840, 1920, 1280, 800];

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum NewType {
    #[default]
    Same,
    Jpg,
    Png,
}

/// What the user asked for.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchChange {
    /// "Holiday" makes "Holiday 1", "Holiday 2"…; empty keeps the names.
    pub name: String,
    pub new_type: NewType,
    /// Widest a picture may be; `None` keeps the size.
    pub max_width: Option<u32>,
}

impl BatchChange {
    /// True when new picture files are made instead of renaming.
    pub fn makes_pictures(&self) -> bool {
        self.new_type != NewType::Same || self.max_width.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedFile {
    pub from: PathBuf,
    pub to: PathBuf,
}

/// Something that was done, to undo it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DoneFile {
    Renamed { from: PathBuf, to: PathBuf },
    Created(PathBuf),
}

fn refuse(message: impl Into<String>) -> DomainError {
    DomainError::InvalidInput(message.into())
}

/// A name Windows accepts for a file, without its extension.
fn check_name(name: &str) -> Result<&str, DomainError> {
    let name = name.trim();
    let stem = name.split('.').next().unwrap_or("").trim().to_lowercase();
    let is_device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if name
        .chars()
        .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
    {
        return Err(refuse(r#"A name can't contain \ / : * ? " < > or |."#));
    }
    if is_device || name.starts_with('.') || name.ends_with('.') {
        return Err(refuse("Windows doesn't accept this name."));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(refuse("This name is too long."));
    }
    Ok(name)
}

/// The type a changed picture gets. Types DeskPilot can't write become JPG.
pub fn format_for(path: &Path, new_type: NewType) -> PictureFormat {
    match new_type {
        NewType::Jpg => PictureFormat::Jpg,
        NewType::Png => PictureFormat::Png,
        NewType::Same if extension_of(path) == "png" => PictureFormat::Png,
        NewType::Same => PictureFormat::Jpg,
    }
}

fn new_extension(path: &Path, change: &BatchChange) -> String {
    let current = path
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !change.makes_pictures() {
        return current;
    }
    match format_for(path, change.new_type) {
        PictureFormat::Png => "png".to_string(),
        PictureFormat::Jpg if extension_of(path) == "jpeg" => current,
        PictureFormat::Jpg => "jpg".to_string(),
    }
}

fn file_name(stem: &str, extension: &str) -> String {
    if extension.is_empty() {
        stem.to_string()
    } else {
        format!("{stem}.{extension}")
    }
}

/// Windows doesn't tell upper and lower case apart in names.
fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// The new place of every file. Fails instead of ever planning to overwrite something.
pub fn plan(
    files: &[PathBuf],
    change: &BatchChange,
    exists: impl Fn(&Path) -> bool,
) -> Result<Vec<PlannedFile>, DomainError> {
    let name = check_name(&change.name)?;
    if change.max_width.is_some_and(|w| !WIDTHS.contains(&w)) {
        return Err(refuse("Choose one of the sizes."));
    }
    let makes_pictures = change.makes_pictures();
    if makes_pictures && !files.iter().all(|f| is_picture(f)) {
        return Err(refuse("Only pictures can get another type or size."));
    }
    let chosen: HashSet<String> = files.iter().map(|f| key(f)).collect();
    let mut taken = HashSet::new();
    let mut planned = Vec::with_capacity(files.len());
    for (i, from) in files.iter().enumerate() {
        let stem = match (name, files.len()) {
            ("", _) => from
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            (name, 1) => name.to_string(),
            (name, _) => format!("{name} {}", i + 1),
        };
        let extension = new_extension(from, change);
        let mut to = from.with_file_name(file_name(&stem, &extension));
        if makes_pictures {
            // The originals stay, so a new picture never takes their name.
            let mut copy = 2;
            while taken.contains(&key(&to)) || exists(&to) {
                to = from.with_file_name(file_name(&format!("{stem} ({copy})"), &extension));
                copy += 1;
            }
        } else if taken.contains(&key(&to)) || (exists(&to) && !chosen.contains(&key(&to))) {
            let name = to.file_name().unwrap_or_default().to_string_lossy();
            return Err(refuse(format!(
                "“{name}” already exists. Choose another name."
            )));
        }
        taken.insert(key(&to));
        planned.push(PlannedFile {
            from: from.clone(),
            to,
        });
    }
    Ok(planned)
}

/// Renames in two steps, so that "2" can become "1" while "1" becomes "2". When one file can't be
/// renamed, all get their old name back.
pub fn rename_all(planned: &[PlannedFile]) -> Result<Vec<DoneFile>, DomainError> {
    let moves: Vec<&PlannedFile> = planned.iter().filter(|p| p.from != p.to).collect();
    let parked: Vec<PathBuf> = moves
        .iter()
        .enumerate()
        .map(|(i, p)| {
            p.from
                .with_file_name(format!("deskpilot-{}-{i}.tmp", std::process::id()))
        })
        .collect();
    let mut done: Vec<(&Path, &Path)> = Vec::new();
    let steps = moves
        .iter()
        .zip(&parked)
        .map(|(p, park)| (p.from.as_path(), park.as_path()))
        .chain(
            moves
                .iter()
                .zip(&parked)
                .map(|(p, park)| (park.as_path(), p.to.as_path())),
        );
    for (from, to) in steps {
        // Checked again: a file may have appeared since the plan was shown.
        if to.exists() || std::fs::rename(from, to).is_err() {
            for (from, to) in done.into_iter().rev() {
                let _ = std::fs::rename(to, from);
            }
            return Err(DomainError::OperationFailed(
                "The files couldn't be renamed. One of them may be open in an app.".to_string(),
            ));
        }
        done.push((from, to));
    }
    Ok(moves
        .into_iter()
        .map(|p| DoneFile::Renamed {
            from: p.from.clone(),
            to: p.to.clone(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(|n| Path::new("/p").join(n)).collect()
    }

    fn names(planned: &[PlannedFile]) -> Vec<String> {
        planned
            .iter()
            .map(|p| p.to.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }

    fn change(name: &str, new_type: NewType, max_width: Option<u32>) -> BatchChange {
        BatchChange {
            name: name.to_string(),
            new_type,
            max_width,
        }
    }

    #[test]
    fn names_are_numbered_and_keep_their_type() {
        let files = paths(&["a.PNG", "b.jpeg", "notes"]);
        let plan = plan(&files, &change(" Holiday ", NewType::Same, None), |_| false).unwrap();
        assert_eq!(
            names(&plan),
            ["Holiday 1.PNG", "Holiday 2.jpeg", "Holiday 3"]
        );
    }

    #[test]
    fn new_pictures_never_take_the_name_of_another_file() {
        let files = paths(&["a.png", "a.jpg", "b.webp"]);
        let there = paths(&["a.png", "a.jpg", "b.webp", "b.jpg"]);
        let exists = |p: &Path| there.contains(&p.to_path_buf());
        let plan = plan(&files, &change("", NewType::Jpg, None), exists).unwrap();
        assert_eq!(names(&plan), ["a (2).jpg", "a (3).jpg", "b (2).jpg"]);
    }

    #[test]
    fn other_types_become_jpg_when_only_the_size_changes() {
        let files = paths(&["a.png", "b.heic"]);
        let plan = plan(&files, &change("x", NewType::Same, Some(1920)), |_| false).unwrap();
        assert_eq!(names(&plan), ["x 1.png", "x 2.jpg"]);
    }

    #[test]
    fn refuses_what_would_go_wrong() {
        let files = paths(&["a.png", "b.txt"]);
        let try_it = |c: BatchChange| plan(&files, &c, |p| p.ends_with("Trip 2.txt"));
        assert!(try_it(change("Trip", NewType::Same, None)).is_err());
        assert!(try_it(change("ok", NewType::Jpg, None)).is_err());
        assert!(try_it(change("ok", NewType::Same, Some(1))).is_err());
        for name in ["a/b", "..\\x", "con", "COM1", "end.", ".hidden", "a\u{7}"] {
            assert!(try_it(change(name, NewType::Same, None)).is_err(), "{name}");
        }
        assert!(try_it(change(&"x".repeat(101), NewType::Same, None)).is_err());
        assert!(try_it(change("fine", NewType::Same, None)).is_ok());
    }

    #[test]
    fn renaming_can_swap_names_and_rolls_back() {
        let dir = std::env::temp_dir().join(format!("deskpilot-batch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for n in ["1", "2"] {
            std::fs::write(dir.join(n), n).unwrap();
        }
        let swap = |a: &str, b: &str| PlannedFile {
            from: dir.join(a),
            to: dir.join(b),
        };
        let done = rename_all(&[swap("1", "2"), swap("2", "1")]).unwrap();
        assert_eq!(done.len(), 2);
        assert_eq!(std::fs::read(dir.join("1")).unwrap(), b"2");
        // The second one doesn't exist, so the first one keeps its name.
        assert!(rename_all(&[swap("1", "3"), swap("gone", "4")]).is_err());
        assert_eq!(std::fs::read(dir.join("1")).unwrap(), b"2");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
