//! The virus check. Microsoft Defender decides what is harmful; DeskPilot shows it and, after the
//! user confirmed it, has a file removed.

use crate::commands::app_alerts::{is_french, show};
use crate::commands::applications::now_unix_ms;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::file_search::SearchRoot;
use crate::core::security_check::{
    CheckKind, Detection, Place, PlaceKind, PlaceState, SecurityDto, SecurityStore,
    is_unfinished_download, what_is_left,
};
use crate::core::settings::SettingsStore;
use crate::error::{DomainError, IpcErrorDto};
use crate::platform::{self, Notification, ScanAnswer, WindowsProcessProvider};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

/// Sent when a check moved on or a harmful file was found or removed.
pub const SECURITY_CHANGED_EVENT: &str = "deskpilot://security-changed";
const SEE_FILE: &str = "see-file";
/// The personal folders a quick check looks at.
const QUICK_FOLDERS: [&str; 3] = ["Desktop", "Downloads", "Documents"];
const MAX_PROGRAMS: usize = 400;
const DOWNLOADS_LOOK_EVERY: Duration = Duration::from_secs(15);
/// Time Microsoft Defender gets to take a file away.
const REMOVE_TIME: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityPageDto {
    #[serde(flatten)]
    pub security: SecurityDto,
    /// `None` when Windows doesn't say.
    pub is_live_protection_on: Option<bool>,
}

fn changed<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit(SECURITY_CHANGED_EVENT, ());
}

fn windows_folder() -> Option<PathBuf> {
    std::env::var_os("SystemRoot").map(PathBuf::from)
}

/// Programs that run now. Those of Windows itself belong to the check of the whole PC.
fn running_programs() -> Vec<PathBuf> {
    let windows = windows_folder().map(|w| w.to_string_lossy().to_lowercase() + "\\");
    let mut seen = HashSet::new();
    let mut programs = Vec::new();
    let _ = WindowsProcessProvider::enumerate_snapshot_entries(|process| {
        if let Some(app) = platform::app_of_process(process.pid) {
            let form = app.program.to_lowercase();
            let is_windows = windows.as_ref().is_some_and(|w| form.starts_with(w));
            if !is_windows && programs.len() < MAX_PROGRAMS && seen.insert(form) {
                programs.push(PathBuf::from(app.program));
            }
        }
        Ok(())
    });
    programs
}

/// What is directly in a folder. Links are left out, so nothing is checked twice.
fn entries(folder: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| !t.is_symlink()))
        .map(|e| e.path())
        .collect()
}

fn usb_places() -> Vec<Place> {
    platform::removable_drives()
        .into_iter()
        .map(|root| {
            let name = root.to_string_lossy().trim_end_matches('\\').to_string();
            Place::new(PlaceKind::Usb, &name, vec![root])
        })
        .collect()
}

fn folder_place(root: SearchRoot) -> Place {
    Place::new(PlaceKind::Folder, &root.label, vec![root.path])
}

fn quick_places() -> Vec<Place> {
    let mut places = vec![Place::new(PlaceKind::RunningApps, "", running_programs())];
    places.extend(
        platform::personal_folders()
            .into_iter()
            .filter(|root| QUICK_FOLDERS.contains(&root.label.as_str()) && root.path.is_dir())
            .map(folder_place),
    );
    places.extend(usb_places());
    places
}

fn whole_places() -> Vec<Place> {
    let variable = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let existing = |paths: Vec<Option<PathBuf>>| -> Vec<PathBuf> {
        let mut paths: Vec<PathBuf> = paths.into_iter().flatten().filter(|p| p.is_dir()).collect();
        paths.dedup();
        paths
    };
    let mut places = vec![Place::new(PlaceKind::RunningApps, "", running_programs())];
    places.extend(
        platform::personal_folders()
            .into_iter()
            .filter(|root| root.path.is_dir())
            .map(folder_place),
    );
    places.push(Place::new(
        PlaceKind::InstalledApps,
        "",
        existing(vec![
            variable("ProgramFiles"),
            variable("ProgramFiles(x86)"),
            variable("ProgramData"),
        ]),
    ));
    places.push(Place::new(
        PlaceKind::AppData,
        "",
        existing(vec![variable("USERPROFILE").map(|p| p.join("AppData"))]),
    ));
    places.push(Place::new(
        PlaceKind::Windows,
        "",
        existing(vec![windows_folder()]),
    ));
    // The programs that run are in these folders too, but they are checked first on purpose.
    let covered: Vec<PathBuf> = places[1..].iter().flat_map(|p| p.paths.clone()).collect();
    for drive in platform::WindowsSystemProvider::query_drives().unwrap_or_default() {
        let root = PathBuf::from(&drive.root_path);
        let name = drive.root_path.trim_end_matches('\\');
        let left = what_is_left(&root, &covered, &entries);
        places.push(Place::new(PlaceKind::Drive, name, left));
    }
    places.extend(usb_places());
    places
}

fn harmful_notification(found: &[Detection], french: bool) -> Option<Notification> {
    let first = found.first()?;
    let name = |path: Option<&Path>| {
        path.and_then(Path::file_name)
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let (file, folder) = (name(Some(&first.path)), name(first.path.parent()));
    let (title, text, button, later) = match (found.len(), french) {
        (1, false) => (
            "Harmful file found".to_string(),
            format!("{file} in {folder}. Don't open it."),
            "See the file",
            "Later",
        ),
        (1, true) => (
            "Fichier dangereux trouvé".to_string(),
            format!("{file} dans {folder}. Ne l'ouvrez pas."),
            "Voir le fichier",
            "Plus tard",
        ),
        (count, false) => (
            format!("{count} harmful files found"),
            format!("{file} and others. Don't open them."),
            "See the files",
            "Later",
        ),
        (count, true) => (
            format!("{count} fichiers dangereux trouvés"),
            format!("{file} et d'autres. Ne les ouvrez pas."),
            "Voir les fichiers",
            "Plus tard",
        ),
    };
    Some(Notification {
        tag: "harmful-file",
        title,
        text,
        button: (button.to_string(), SEE_FILE),
        later: later.to_string(),
        later_answer: None,
    })
}

/// Remembers harmful files and tells the user about new ones.
fn report<R: Runtime>(app: &AppHandle<R>, found: Vec<Detection>) {
    let new = app.state::<SecurityStore>().add(found);
    if let Some(notification) = harmful_notification(&new, is_french(app)) {
        show(app, &notification, "security", None);
    }
}

fn run_check<R: Runtime>(app: &AppHandle<R>, run: u32, places: Vec<Place>) {
    let store = app.state::<SecurityStore>();
    let is_stopped = || store.is_stopped(run);
    let (mut found, mut answers, mut last_error) = (Vec::new(), 0, None);
    for (index, place) in places.iter().enumerate() {
        store.set_place(run, index, PlaceState::Checking, 0);
        changed(app);
        let (mut harmful, mut failed) = (Vec::new(), 0);
        for path in &place.paths {
            match platform::scan(path, &is_stopped) {
                Ok(ScanAnswer::Clean) => answers += 1,
                Ok(ScanAnswer::Harmful(new)) => {
                    answers += 1;
                    harmful.extend(new);
                }
                Ok(ScanAnswer::Stopped) => break,
                // Gone in the meantime, which is fine.
                Err(_) if !path.exists() => {}
                Err(error) => {
                    failed += 1;
                    last_error = Some(error);
                }
            }
            if is_stopped() {
                break;
            }
        }
        let count = harmful.len();
        found.extend(store.add(harmful));
        if is_stopped() {
            break;
        }
        // Without one answer so far, the other places would not get one either.
        if answers == 0
            && let Some(error) = last_error.take()
        {
            store.finish(run, Some(IpcErrorDto::from(error).message), now_unix_ms());
            changed(app);
            return;
        }
        let state = match (count, failed) {
            (1.., _) => PlaceState::Harmful,
            (0, 0) => PlaceState::Clean,
            _ => PlaceState::Partly,
        };
        store.set_place(run, index, state, count);
    }
    store.finish(run, None, now_unix_ms());
    changed(app);
    if let Some(notification) = harmful_notification(&found, is_french(app)) {
        show(app, &notification, "security", None);
    }
}

fn start<R: Runtime>(
    app: &AppHandle<R>,
    kind: CheckKind,
    places: Vec<Place>,
) -> Result<SecurityPageDto, IpcErrorDto> {
    let run = app.state::<SecurityStore>().start(kind, &places)?;
    let handle = app.clone();
    std::thread::spawn(move || run_check(&handle, run, places));
    Ok(page(app))
}

fn page<R: Runtime>(app: &AppHandle<R>) -> SecurityPageDto {
    SecurityPageDto {
        security: app.state::<SecurityStore>().get(),
        is_live_protection_on: platform::is_live_protection_on(),
    }
}

#[tauri::command(async)]
pub fn get_security<R: Runtime>(app: AppHandle<R>) -> SecurityPageDto {
    page(&app)
}

#[tauri::command(async)]
pub fn start_quick_check<R: Runtime>(app: AppHandle<R>) -> Result<SecurityPageDto, IpcErrorDto> {
    start(&app, CheckKind::Quick, quick_places())
}

#[tauri::command(async)]
pub fn start_whole_check<R: Runtime>(app: AppHandle<R>) -> Result<SecurityPageDto, IpcErrorDto> {
    start(&app, CheckKind::Whole, whole_places())
}

/// Lets the user choose what to check in Windows' own dialog.
#[tauri::command(async)]
pub fn check_chosen<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    folder: bool,
) -> Result<SecurityPageDto, IpcErrorDto> {
    let hwnd = window.hwnd().map_or(0, |h| h.0 as usize);
    let paths = if folder {
        platform::pick_folder(hwnd)?.into_iter().collect()
    } else {
        platform::pick_files(hwnd)?.unwrap_or_default()
    };
    if paths.is_empty() {
        return Ok(page(&app));
    }
    let places = paths
        .into_iter()
        .map(|path| {
            let name = path.file_name().unwrap_or(path.as_os_str());
            let name = name.to_string_lossy().into_owned();
            Place::new(PlaceKind::Chosen, &name, vec![path])
        })
        .collect();
    start(&app, CheckKind::Chosen, places)
}

#[tauri::command(async)]
pub fn stop_check<R: Runtime>(app: AppHandle<R>) -> SecurityPageDto {
    app.state::<SecurityStore>().stop();
    changed(&app);
    page(&app)
}

#[tauri::command(async)]
pub fn show_harmful_file(store: State<'_, SecurityStore>, id: u32) -> Result<(), IpcErrorDto> {
    Ok(platform::show_in_folder(&store.find(id)?.path)?)
}

/// Removes a harmful file: first Microsoft Defender puts it in quarantine, and if it leaves the
/// file where it is, the file is checked once more and then deleted.
#[tauri::command(async)]
pub fn remove_harmful_file<R: Runtime>(
    app: AppHandle<R>,
    id: u32,
    confirmed: bool,
) -> Result<SecurityPageDto, IpcErrorDto> {
    if !confirmed {
        return Err(DomainError::PermissionDenied(
            "This command must be confirmed first.".to_string(),
        )
        .into());
    }
    let store = app.state::<SecurityStore>();
    let file = store.find(id)?;
    if file.path.exists() {
        // Its answer doesn't matter: what counts is whether the file is gone.
        let _ = platform::quarantine(&file.path);
        let steps = 10;
        for _ in 0..steps {
            if !file.path.exists() {
                break;
            }
            std::thread::sleep(REMOVE_TIME / steps);
        }
    }
    if file.path.exists() {
        delete(&file)?;
    }
    store.forget(id);
    changed(&app);
    Ok(page(&app))
}

fn delete(file: &Detection) -> Result<(), DomainError> {
    let refused = || {
        DomainError::OperationFailed(
            "Windows didn't let DeskPilot remove this file. Remove it in Windows Security."
                .to_string(),
        )
    };
    // An archive or mailbox may hold other things the user needs.
    let is_plain_file = std::fs::symlink_metadata(&file.path).is_ok_and(|m| m.is_file());
    if file.is_inside || !is_plain_file {
        return Err(refused());
    }
    match platform::scan(&file.path, &|| false)? {
        // It was replaced by a harmless file.
        ScanAnswer::Clean | ScanAnswer::Stopped => Ok(()),
        ScanAnswer::Harmful(_) => std::fs::remove_file(&file.path).map_err(|_| refused()),
    }
}

/// The user says this file is fine.
#[tauri::command(async)]
pub fn ignore_harmful_file<R: Runtime>(
    app: AppHandle<R>,
    id: u32,
) -> Result<SecurityPageDto, IpcErrorDto> {
    app.state::<SecurityStore>().ignore(id)?;
    changed(&app);
    Ok(page(&app))
}

#[tauri::command(async)]
pub fn open_windows_security() -> Result<(), IpcErrorDto> {
    Ok(platform::open_settings_page("windowsdefender://threat")?)
}

#[tauri::command]
pub fn set_check_downloads<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.check_downloads = enabled)?;
    notify(&app)
}

/// What tells two versions of a file apart.
type Version = (u64, Option<SystemTime>);

/// New downloads that have not changed since the look before.
#[derive(Default)]
struct NewDownloads {
    /// Every file in the folder, and whether it was dealt with.
    known: Option<HashMap<PathBuf, (Version, bool)>>,
}

impl NewDownloads {
    fn look(&mut self, files: Vec<(PathBuf, Version)>) -> Vec<PathBuf> {
        // What is there at the start is not new.
        let Some(before) = self.known.take() else {
            let old = files.into_iter().map(|(p, v)| (p, (v, true))).collect();
            self.known = Some(old);
            return Vec::new();
        };
        let mut ready = Vec::new();
        let mut now = HashMap::new();
        for (path, version) in files {
            let is_done = match before.get(&path) {
                Some((same, true)) if *same == version => true,
                Some((same, false)) if *same == version => {
                    ready.push(path.clone());
                    true
                }
                _ => false,
            };
            now.insert(path, (version, is_done));
        }
        self.known = Some(now);
        ready
    }
}

fn files_in(folder: &Path) -> Vec<(PathBuf, Version)> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let data = entry.metadata().ok().filter(|m| m.is_file())?;
            let path = entry.path();
            let is_ready = data.len() > 0
                && !is_unfinished_download(&path)
                && !platform::is_online_only(&path);
            is_ready.then(|| (path, (data.len(), data.modified().ok())))
        })
        .collect()
}

/// Checks each finished download once, while this is switched on.
pub fn watch_downloads<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        let mut downloads = NewDownloads::default();
        loop {
            std::thread::sleep(DOWNLOADS_LOOK_EVERY);
            let is_wanted = app
                .state::<SettingsStore>()
                .get()
                .is_ok_and(|s| s.check_downloads);
            if !is_wanted {
                downloads = NewDownloads::default();
                continue;
            }
            let Some(folder) = platform::personal_folders()
                .into_iter()
                .find(|root| root.label == "Downloads")
            else {
                continue;
            };
            let mut found = Vec::new();
            for path in downloads.look(files_in(&folder.path)) {
                if let Ok(ScanAnswer::Harmful(new)) = platform::scan(&path, &|| false) {
                    found.extend(new);
                }
            }
            if !found.is_empty() {
                report(&app, found);
                changed(&app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detection(path: &str) -> Detection {
        Detection {
            path: PathBuf::from(path),
            threat: "Trojan:Win32/Test".to_string(),
            is_inside: false,
        }
    }

    #[test]
    fn checks_a_download_once_it_is_finished() {
        let file = |name: &str, size| (PathBuf::from(name), (size, None));
        let mut downloads = NewDownloads::default();
        assert!(downloads.look(vec![file("old.zip", 5)]).is_empty());
        let now = vec![file("old.zip", 5), file("new.exe", 10)];
        assert!(downloads.look(now).is_empty());
        let now = vec![file("old.zip", 5), file("new.exe", 20)];
        assert!(downloads.look(now.clone()).is_empty());
        assert_eq!(downloads.look(now.clone()), [PathBuf::from("new.exe")]);
        assert!(downloads.look(now).is_empty());
    }

    #[test]
    fn says_which_file_is_harmful() {
        let one = [detection(r"C:\Users\me\Downloads\game.exe")];
        let n = harmful_notification(&one, false).unwrap();
        assert_eq!(n.title, "Harmful file found");
        assert_eq!(n.text, "game.exe in Downloads. Don't open it.");
        let two = [one[0].clone(), detection(r"C:\b.exe")];
        let n = harmful_notification(&two, true).unwrap();
        assert_eq!(n.title, "2 fichiers dangereux trouvés");
        assert!(harmful_notification(&[], false).is_none());
    }

    #[test]
    fn a_whole_check_looks_at_every_drive_once() {
        let places = whole_places();
        let paths: Vec<&PathBuf> = places[1..].iter().flat_map(|p| &p.paths).collect();
        assert!(places.iter().any(|p| p.kind == PlaceKind::Drive));
        for (i, a) in paths.iter().enumerate() {
            for b in &paths[i + 1..] {
                assert!(a != b, "{a:?} twice");
            }
        }
        assert!(quick_places().len() < places.len());
    }

    #[test]
    fn never_deletes_an_archive_or_a_harmless_file() {
        let file = std::env::temp_dir().join(format!("deskpilot-fine-{}", std::process::id()));
        std::fs::write(&file, "fine").unwrap();
        let mut known = detection(file.to_str().unwrap());
        // Harmless, or Microsoft Defender is off on this machine.
        let _ = delete(&known);
        assert!(file.exists());
        known.is_inside = true;
        assert!(delete(&known).is_err());
        assert!(file.exists());
        std::fs::remove_file(file).unwrap();
    }
}
