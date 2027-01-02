//! What a virus check looks at, and what it found. No Windows dependencies.
//!
//! DeskPilot has no virus knowledge of its own. Microsoft Defender, the antivirus of Windows,
//! decides what is harmful. This reads its answer and remembers the harmful files.

use crate::core::persistence::write_atomic;
use crate::error::DomainError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

pub const SECURITY_FILE_NAME: &str = "security-check.json";
const FORMAT_VERSION: u32 = 1;
const MAX_FINDINGS: usize = 200;
/// Files Windows keeps locked at the top of a drive.
const SKIPPED: &[&str] = &[
    "dumpstack.log",
    "dumpstack.log.tmp",
    "hiberfil.sys",
    "pagefile.sys",
    "swapfile.sys",
    "system volume information",
];

/// A harmful file, as Microsoft Defender reported it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    pub path: PathBuf,
    /// For example `Trojan:Win32/Wacatac.B!ml`.
    pub threat: String,
    /// It is inside this file, such as an archive or a mailbox.
    pub is_inside: bool,
}

/// Reads the harmful files from what `MpCmdRun` printed. Looks at the form of the values and not
/// at the words before them, which may be in another language.
pub fn parse_detections(output: &str) -> Vec<Detection> {
    let mut found: Vec<Detection> = Vec::new();
    let mut threat = String::new();
    for line in output.lines() {
        let Some((_, value)) = line.split_once(" : ") else {
            continue;
        };
        let value = value.trim();
        if is_threat_name(value) {
            threat = value.to_string();
        } else if is_full_path(value) && !threat.is_empty() {
            let (path, is_inside) = match value.split_once("->") {
                Some((outer, _)) => (outer, true),
                None => (value, false),
            };
            let path = PathBuf::from(path);
            match found.iter_mut().find(|d| d.path == path) {
                Some(known) => known.is_inside |= is_inside,
                None => found.push(Detection {
                    path,
                    threat: threat.clone(),
                    is_inside,
                }),
            }
        }
    }
    found
}

/// `Virus:DOS/EICAR_Test_File`.
fn is_threat_name(value: &str) -> bool {
    value.split_once(':').is_some_and(|(kind, rest)| {
        kind.len() > 1 && kind.chars().all(|c| c.is_ascii_alphanumeric()) && rest.contains('/')
    }) && !value.contains('\\')
}

/// `C:\folder\file`.
fn is_full_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":\\"
}

/// The newest folder of Microsoft Defender, by its version number: `4.18.25110.5-0`.
pub fn newest_version(names: Vec<String>) -> Option<String> {
    names
        .into_iter()
        .filter(|name| name.starts_with(|c: char| c.is_ascii_digit()))
        .max_by_key(|name| {
            name.split(['.', '-'])
                .map(|part| part.parse::<u64>().unwrap_or(0))
                .collect::<Vec<_>>()
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckKind {
    Quick,
    Whole,
    Chosen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaceKind {
    RunningApps,
    /// Desktop, Documents, Downloads, Pictures, Music or Videos, by name.
    Folder,
    InstalledApps,
    AppData,
    Windows,
    /// A USB stick or memory card.
    Usb,
    Drive,
    Chosen,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub kind: PlaceKind,
    pub name: String,
    pub paths: Vec<PathBuf>,
}

impl Place {
    pub fn new(kind: PlaceKind, name: &str, paths: Vec<PathBuf>) -> Self {
        Self {
            kind,
            name: name.to_string(),
            paths,
        }
    }
}

fn same_form(path: &Path) -> String {
    path.to_string_lossy().trim_end_matches('\\').to_lowercase()
}

/// Everything in `folder` that is not in `covered`, so no file is checked twice.
pub fn what_is_left(
    folder: &Path,
    covered: &[PathBuf],
    list: &dyn Fn(&Path) -> Vec<PathBuf>,
) -> Vec<PathBuf> {
    let covered_forms: Vec<String> = covered.iter().map(|p| same_form(p)).collect();
    let mut left = Vec::new();
    for entry in list(folder) {
        let form = same_form(&entry);
        let inside = format!("{form}\\");
        let name = form.rsplit('\\').next().unwrap_or_default();
        if covered_forms.contains(&form) || SKIPPED.contains(&name) {
            continue;
        }
        if covered_forms.iter().any(|c| c.starts_with(&inside)) {
            left.extend(what_is_left(&entry, covered, list));
        } else {
            left.push(entry);
        }
    }
    left
}

/// A download that is still running, by its name.
pub fn is_unfinished_download(path: &Path) -> bool {
    const ENDINGS: &[&str] = &[
        "crdownload",
        "part",
        "partial",
        "tmp",
        "download",
        "opdownload",
    ];
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ENDINGS.contains(&e.to_lowercase().as_str()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaceState {
    Waiting,
    Checking,
    Clean,
    Harmful,
    /// Microsoft Defender could not check all of it.
    Partly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceDto {
    pub kind: PlaceKind,
    pub name: String,
    pub state: PlaceState,
    pub harmful: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckDto {
    pub kind: CheckKind,
    pub places: Vec<PlaceDto>,
    pub is_running: bool,
    pub was_stopped: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingDto {
    pub id: u32,
    pub name: String,
    /// Name of the folder it is in. Never a full path.
    pub folder: String,
    pub threat: String,
    pub is_inside: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastCheckDto {
    pub kind: CheckKind,
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityDto {
    pub check: Option<CheckDto>,
    pub findings: Vec<FindingDto>,
    pub last_check: Option<LastCheckDto>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityFile {
    version: u32,
    findings: Vec<Detection>,
    last_check: Option<LastCheckDto>,
}

#[derive(Default)]
struct Inner {
    check: Option<CheckDto>,
    /// Goes up with every check, so an old one can't change a new one.
    run: u32,
    findings: Vec<(u32, Detection)>,
    next_id: u32,
    /// Hidden by the user until DeskPilot closes.
    ignored: Vec<PathBuf>,
    last_check: Option<LastCheckDto>,
}

/// The running check and the harmful files that are still there.
#[derive(Default)]
pub struct SecurityStore {
    path: OnceLock<PathBuf>,
    inner: Mutex<Inner>,
}

impl SecurityStore {
    /// The file is treated as untrusted: a path in it only ever leads to a new check.
    pub fn attach_file(&self, path: PathBuf) {
        let saved = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<SecurityFile>(&raw).ok())
            .filter(|file| file.version == FORMAT_VERSION);
        if let Some(file) = saved {
            let mut inner = self.lock();
            inner.last_check = file.last_check;
            for finding in file.findings.into_iter().take(MAX_FINDINGS) {
                if is_full_path(&finding.path.to_string_lossy()) && finding.path.is_file() {
                    add(&mut inner, finding);
                }
            }
        }
        let _ = self.path.set(path);
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn save(&self, inner: &Inner) {
        let file = SecurityFile {
            version: FORMAT_VERSION,
            findings: inner.findings.iter().map(|(_, d)| d.clone()).collect(),
            last_check: inner.last_check,
        };
        if let (Some(path), Ok(json)) = (self.path.get(), serde_json::to_string(&file)) {
            // Not saved only means that the next check has to find them again.
            let _ = write_atomic(path, &json);
        }
    }

    pub fn get(&self) -> SecurityDto {
        let mut inner = self.lock();
        let before = inner.findings.len();
        // Removed by the user or by Windows in the meantime.
        inner.findings.retain(|(_, d)| d.path.exists());
        if inner.findings.len() != before {
            self.save(&inner);
        }
        SecurityDto {
            check: inner.check.clone(),
            findings: inner
                .findings
                .iter()
                .map(|(id, detection)| describe(*id, detection))
                .collect(),
            last_check: inner.last_check,
        }
    }

    /// Returns the number of this check, or an error while another one runs.
    pub fn start(&self, kind: CheckKind, places: &[Place]) -> Result<u32, DomainError> {
        let mut inner = self.lock();
        if inner.check.as_ref().is_some_and(|c| c.is_running) {
            return Err(DomainError::OperationFailed(
                "A check is already running.".to_string(),
            ));
        }
        inner.run = inner.run.wrapping_add(1);
        inner.check = Some(CheckDto {
            kind,
            places: places
                .iter()
                .map(|p| PlaceDto {
                    kind: p.kind,
                    name: p.name.clone(),
                    state: PlaceState::Waiting,
                    harmful: 0,
                })
                .collect(),
            is_running: true,
            was_stopped: false,
            error: None,
        });
        Ok(inner.run)
    }

    pub fn is_stopped(&self, run: u32) -> bool {
        let inner = self.lock();
        inner.run != run || !inner.check.as_ref().is_some_and(|c| c.is_running)
    }

    pub fn stop(&self) {
        if let Some(check) = self.lock().check.as_mut().filter(|c| c.is_running) {
            check.is_running = false;
            check.was_stopped = true;
            for place in &mut check.places {
                if place.state == PlaceState::Checking {
                    place.state = PlaceState::Waiting;
                }
            }
        }
    }

    pub fn set_place(&self, run: u32, index: usize, state: PlaceState, harmful: usize) {
        let mut inner = self.lock();
        if inner.run != run {
            return;
        }
        if let Some(check) = inner.check.as_mut().filter(|c| c.is_running)
            && let Some(place) = check.places.get_mut(index)
        {
            place.state = state;
            place.harmful = harmful;
        }
    }

    /// Ends a check that was not stopped.
    pub fn finish(&self, run: u32, error: Option<String>, now_ms: u64) {
        let mut inner = self.lock();
        if inner.run != run {
            return;
        }
        let Some(check) = inner.check.as_mut().filter(|c| c.is_running) else {
            return;
        };
        check.is_running = false;
        let (kind, is_done) = (check.kind, error.is_none());
        check.error = error;
        if is_done && kind != CheckKind::Chosen {
            inner.last_check = Some(LastCheckDto {
                kind,
                at_ms: now_ms,
            });
            self.save(&inner);
        }
    }

    /// Remembers harmful files. Returns those the user doesn't know about yet.
    pub fn add(&self, detections: Vec<Detection>) -> Vec<Detection> {
        let mut inner = self.lock();
        let new: Vec<Detection> = detections
            .into_iter()
            .filter(|d| add(&mut inner, d.clone()))
            .collect();
        if !new.is_empty() {
            self.save(&inner);
        }
        new
    }

    pub fn find(&self, id: u32) -> Result<Detection, DomainError> {
        self.lock()
            .findings
            .iter()
            .find(|(known, _)| *known == id)
            .map(|(_, detection)| detection.clone())
            .ok_or_else(|| DomainError::NotFound("This file is no longer there.".to_string()))
    }

    pub fn forget(&self, id: u32) {
        let mut inner = self.lock();
        inner.findings.retain(|(known, _)| *known != id);
        self.save(&inner);
    }

    /// The user says this file is fine.
    pub fn ignore(&self, id: u32) -> Result<(), DomainError> {
        let path = self.find(id)?.path;
        self.lock().ignored.push(path);
        self.forget(id);
        Ok(())
    }
}

fn add(inner: &mut Inner, detection: Detection) -> bool {
    let is_known = inner.findings.iter().any(|(_, d)| d.path == detection.path)
        || inner.ignored.contains(&detection.path);
    if is_known || inner.findings.len() >= MAX_FINDINGS {
        return false;
    }
    inner.next_id += 1;
    let id = inner.next_id;
    inner.findings.push((id, detection));
    true
}

fn describe(id: u32, detection: &Detection) -> FindingDto {
    let name = |path: Option<&Path>| {
        path.and_then(Path::file_name)
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    FindingDto {
        id,
        name: name(Some(&detection.path)),
        folder: name(detection.path.parent()),
        threat: detection.threat.clone(),
        is_inside: detection.is_inside,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = concat!(
        "Scan starting...\r\nScan finished.\r\nScanning C:\\Users\\me\\Downloads found 2 threats.\r\n\r\n",
        "<===========================LIST OF DETECTED THREATS==========================>\r\n",
        "----------------------------- Threat information ------------------------------\r\n",
        "Threat                  : Virus:DOS/EICAR_Test_File\r\n",
        "Resources               : 2 total\r\n",
        "    file                : C:\\Users\\me\\Downloads\\été : 1.com\r\n",
        "    containerfile       : C:\\Users\\me\\Downloads\\b.zip\r\n",
        "    file                : C:\\Users\\me\\Downloads\\b.zip->eicar.com\r\n",
        "-------------------------------------------------------------------------------\r\n",
    );

    fn detection(path: &str) -> Detection {
        Detection {
            path: PathBuf::from(path),
            threat: "Virus:DOS/EICAR_Test_File".to_string(),
            is_inside: false,
        }
    }

    #[test]
    fn reads_the_answer_of_microsoft_defender() {
        let mut inside = detection(r"C:\Users\me\Downloads\b.zip");
        inside.is_inside = true;
        assert_eq!(
            parse_detections(ANSWER),
            [detection(r"C:\Users\me\Downloads\été : 1.com"), inside]
        );
        assert!(parse_detections("Scanning C:\\x found no threats.").is_empty());
        assert!(parse_detections("[Failed][0x80070002] Not found : C:\\x\\y.").is_empty());
    }

    #[test]
    fn picks_the_newest_version_by_number() {
        let names = ["4.18.9.1-0", "4.18.25110.5-0", "4.18.2211.5-0", "Backup"];
        assert_eq!(
            newest_version(names.map(str::to_string).to_vec()).as_deref(),
            Some("4.18.25110.5-0")
        );
        assert_eq!(newest_version(Vec::new()), None);
    }

    #[test]
    fn checks_everything_else_once() {
        let list = |folder: &Path| -> Vec<PathBuf> {
            let names: &[&str] = match folder.to_str().unwrap() {
                r"C:\" => &["Windows", "Users", "Games", "pagefile.sys"],
                r"C:\Users" => &["me", "Public"],
                r"C:\Users\me" => &["Downloads", "desktop", "code"],
                _ => &[],
            };
            names.iter().map(|n| folder.join(n)).collect()
        };
        let covered = [
            r"C:\Windows",
            r"C:\Users\me\Downloads",
            r"C:\Users\me\Desktop",
        ]
        .map(PathBuf::from);
        assert_eq!(
            what_is_left(Path::new(r"C:\"), &covered, &list),
            [r"C:\Users\me\code", r"C:\Users\Public", r"C:\Games"].map(PathBuf::from)
        );
    }

    #[test]
    fn waits_for_downloads_to_finish() {
        assert!(is_unfinished_download(Path::new("a.exe.CRDOWNLOAD")));
        assert!(!is_unfinished_download(Path::new("a.exe")));
    }

    #[test]
    fn runs_one_check_at_a_time_and_an_old_one_changes_nothing() {
        let store = SecurityStore::default();
        let places = [Place::new(PlaceKind::Folder, "Desktop", Vec::new())];
        let first = store.start(CheckKind::Quick, &places).unwrap();
        assert!(store.start(CheckKind::Whole, &places).is_err());
        store.set_place(first, 0, PlaceState::Checking, 0);
        store.stop();
        assert!(store.is_stopped(first));
        let check = store.get().check.unwrap();
        assert!(check.was_stopped && check.places[0].state == PlaceState::Waiting);

        let second = store.start(CheckKind::Whole, &places).unwrap();
        store.set_place(first, 0, PlaceState::Harmful, 3);
        store.finish(first, None, 5);
        assert!(!store.is_stopped(second));
        store.set_place(second, 0, PlaceState::Clean, 0);
        store.finish(second, None, 7);
        let dto = store.get();
        assert_eq!(dto.check.unwrap().places[0].state, PlaceState::Clean);
        assert_eq!(dto.last_check.unwrap().at_ms, 7);
    }

    #[test]
    fn keeps_harmful_files_until_they_are_gone() {
        let folder = std::env::temp_dir().join(format!("deskpilot-sec-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("bad.exe");
        std::fs::write(&file, "x").unwrap();
        let bad = detection(file.to_str().unwrap());

        let store = SecurityStore::default();
        store.attach_file(folder.join("state.json"));
        assert_eq!(store.add(vec![bad.clone(), bad.clone()]).len(), 1);
        assert!(store.add(vec![bad.clone()]).is_empty());

        let again = SecurityStore::default();
        again.attach_file(folder.join("state.json"));
        let found = again.get().findings;
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "bad.exe");
        assert!(!found[0].folder.contains('\\'));

        again.ignore(found[0].id).unwrap();
        assert!(again.add(vec![bad.clone()]).is_empty());
        std::fs::remove_file(&file).unwrap();
        assert!(store.get().findings.is_empty());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
