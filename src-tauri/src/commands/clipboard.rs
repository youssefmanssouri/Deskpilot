//! Clipboard history commands. The page gets IDs, previews and thumbnails only.

use crate::commands::launcher::PreviousWindow;
use crate::commands::quick_search::program_name;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::ClipboardStore;
use crate::core::clipboard_history::{ClipContent, ClipDto};
use crate::core::launcher::LAUNCHER_WINDOW_LABEL;
use crate::core::settings::{
    IgnoredProgram, MAX_IGNORED_PROGRAMS, SettingsStore, normalize_program_name,
};
use crate::error::{DomainError, IpcErrorDto};
use crate::platform::{ClipboardWatcher, CopiedItem};
use crate::state::AppState;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, Runtime, State};

/// Present only while clipboard history is on.
#[derive(Default)]
pub struct ClipboardWatch(Mutex<Option<ClipboardWatcher>>);

/// A program that can be left out of the clipboard history.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardAppDto {
    /// File name such as "notepad.exe"; sent back to choose the program.
    pub program: String,
    pub name: String,
    pub ignored: bool,
}

/// Starts or stops watching the clipboard.
pub fn watch_clipboard<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> Result<(), DomainError> {
    let watch = app.state::<ClipboardWatch>();
    let mut watcher = watch.0.lock().unwrap_or_else(PoisonError::into_inner);
    if !enabled {
        *watcher = None;
    } else if watcher.is_none() {
        let app = app.clone();
        *watcher = Some(ClipboardWatcher::start(move |item| remember(&app, item))?);
    }
    Ok(())
}

/// Folder of the kept items. Local, so it is never copied to another PC with the user profile.
pub fn clipboard_folder<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let folder = app.path().app_local_data_dir().ok()?;
    Some(folder.join("clipboard"))
}

fn remember<R: Runtime>(app: &AppHandle<R>, item: CopiedItem) {
    let programs = [item.owner.as_deref(), item.foreground.as_deref()];
    let Ok(settings) = app.state::<SettingsStore>().get() else {
        return;
    };
    if is_ignored(&settings.clipboard_ignored, &programs) {
        return;
    }
    // A page inside an app copies through a helper process whose name says nothing.
    let source = programs
        .iter()
        .flatten()
        .filter(|p| file_name(p).as_deref() != Some("msedgewebview2.exe"))
        .find_map(|program| {
            let (_, apps) = app.state::<AppState>().catalog_snapshot().ok()?;
            program_name(&apps, program)
        });
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
    app.state::<ClipboardStore>().add(item.content, source, now);
}

fn file_name(program: &str) -> Option<String> {
    normalize_program_name(Path::new(program).file_name()?.to_str()?)
}

fn is_ignored(ignored: &[IgnoredProgram], programs: &[Option<&str>]) -> bool {
    programs
        .iter()
        .flatten()
        .filter_map(|program| file_name(program))
        .any(|name| ignored.iter().any(|i| i.program == name))
}

#[tauri::command(async)]
pub fn list_clips(clips: State<'_, ClipboardStore>) -> Vec<ClipDto> {
    clips.list()
}

/// Thumbnail of a copied picture as raw RGBA bytes, like `get_application_icon`; empty for text.
#[tauri::command(async)]
pub fn get_clip_thumbnail(clips: State<'_, ClipboardStore>, clip_id: String) -> Response {
    Response::new(clips.thumbnail(&clip_id).unwrap_or_default())
}

/// Copies an item again, closes the launcher and pastes it into the window the user came from.
/// Returns false when it could only be copied, because that window is gone.
#[tauri::command(async)]
pub fn paste_clip<R: Runtime>(
    app: AppHandle<R>,
    clips: State<'_, ClipboardStore>,
    clip_id: String,
) -> Result<bool, IpcErrorDto> {
    let content = clips.content(&clip_id)?;
    Ok(paste_content(app, &content)?)
}

/// Copies an item without pasting it.
#[tauri::command(async)]
pub fn copy_clip<R: Runtime>(
    app: AppHandle<R>,
    clips: State<'_, ClipboardStore>,
    clip_id: String,
) -> Result<(), IpcErrorDto> {
    let content = clips.content(&clip_id)?;
    Ok(crate::platform::write_clipboard(
        launcher_handle(&app)?,
        &content,
    )?)
}

/// Copies `content`, closes the launcher and pastes into the window the user came from.
pub(super) fn paste_content<R: Runtime>(
    app: AppHandle<R>,
    content: &ClipContent,
) -> Result<bool, DomainError> {
    crate::platform::write_clipboard(launcher_handle(&app)?, content)?;
    let previous = app.state::<PreviousWindow>().get();
    Ok(crate::platform::paste_into(previous, || {
        crate::commands::launcher::hide_launcher(app);
    }))
}

/// Handle of the launcher window.
pub(super) fn launcher_handle<R: Runtime>(app: &AppHandle<R>) -> Result<usize, DomainError> {
    app.get_webview_window(LAUNCHER_WINDOW_LABEL)
        .and_then(|window| window.hwnd().ok())
        .map(|handle| handle.0 as usize)
        .ok_or_else(|| DomainError::Unavailable("The launcher window is missing.".to_string()))
}

/// Keeps an item, or stops keeping it. Returns the updated list, as does `remove_clip`.
#[tauri::command(async)]
pub fn set_clip_kept(
    clips: State<'_, ClipboardStore>,
    clip_id: String,
    kept: bool,
) -> Result<Vec<ClipDto>, IpcErrorDto> {
    clips.set_kept(&clip_id, kept)?;
    Ok(clips.list())
}

#[tauri::command(async)]
pub fn remove_clip(
    clips: State<'_, ClipboardStore>,
    clip_id: String,
) -> Result<Vec<ClipDto>, IpcErrorDto> {
    clips.remove(&clip_id)?;
    Ok(clips.list())
}

/// Forgets everything that was copied, including the kept items.
#[tauri::command(async)]
pub fn clear_clips<R: Runtime>(
    app: AppHandle<R>,
    clips: State<'_, ClipboardStore>,
) -> Result<SettingsDto, IpcErrorDto> {
    clips.clear()?;
    notify(&app)
}

/// Turning history off also forgets everything that was copied.
#[tauri::command(async)]
pub fn set_clipboard_history<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    let clips = app.state::<ClipboardStore>();
    watch_clipboard(&app, enabled)?;
    let forgotten = clips.set_enabled(enabled);
    app.state::<SettingsStore>()
        .update(|s| s.clipboard_history = enabled)?;
    forgotten?;
    notify(&app)
}

/// Programs to choose from: known apps, open ones, and those already chosen.
#[tauri::command(async)]
pub fn list_clipboard_apps(
    state: State<'_, AppState>,
    settings: State<'_, SettingsStore>,
) -> Result<Vec<ClipboardAppDto>, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot()?;
    let known = apps.iter().filter_map(|a| {
        Some((
            file_name(a.target_path.as_deref()?)?,
            a.display_name.clone(),
        ))
    });
    let open = crate::platform::list_open_windows()
        .into_iter()
        .filter_map(|w| {
            let program = w.program?;
            Some((file_name(&program)?, program_name(&apps, &program)?))
        });
    Ok(choices(
        &settings.get()?.clipboard_ignored,
        known.chain(open),
    ))
}

/// One entry per program, chosen ones first, then by name.
fn choices(
    ignored: &[IgnoredProgram],
    programs: impl Iterator<Item = (String, String)>,
) -> Vec<ClipboardAppDto> {
    let mut names: BTreeMap<String, String> = ignored
        .iter()
        .map(|i| (i.program.clone(), i.name.clone()))
        .collect();
    for (program, name) in programs {
        // Several shortcuts can start one program; the shortest name is its own.
        let entry = names.entry(program).or_insert_with(|| name.clone());
        if name.len() < entry.len() {
            *entry = name;
        }
    }
    let mut list: Vec<ClipboardAppDto> = names
        .into_iter()
        .map(|(program, name)| ClipboardAppDto {
            ignored: ignored.iter().any(|i| i.program == program),
            program,
            name,
        })
        .collect();
    list.sort_by_cached_key(|a| (!a.ignored, a.name.to_lowercase()));
    list
}

/// Never remember copies from a program, or remember them again. Only a program from the list
/// above can be added.
#[tauri::command(async)]
pub fn set_clipboard_app_ignored(
    state: State<'_, AppState>,
    settings: State<'_, SettingsStore>,
    program: String,
    ignored: bool,
) -> Result<Vec<ClipboardAppDto>, IpcErrorDto> {
    let list = list_clipboard_apps(state.clone(), settings.clone())?;
    let app = list
        .iter()
        .find(|a| a.program == program)
        .ok_or_else(|| DomainError::NotFound("This app is no longer in the list.".to_string()))?;
    if ignored && !app.ignored && list.iter().filter(|a| a.ignored).count() >= MAX_IGNORED_PROGRAMS
    {
        return Err(DomainError::InvalidInput("Too many apps are chosen.".to_string()).into());
    }
    let chosen = IgnoredProgram {
        program: app.program.clone(),
        name: app.name.clone(),
    };
    settings.update(|s| {
        s.clipboard_ignored.retain(|i| i.program != chosen.program);
        if ignored {
            s.clipboard_ignored.push(chosen);
        }
    })?;
    list_clipboard_apps(state, settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ignored(program: &str) -> IgnoredProgram {
        IgnoredProgram {
            program: program.to_string(),
            name: "Old name of the app".to_string(),
        }
    }

    #[test]
    fn a_copy_is_ignored_by_its_owner_or_the_app_in_front() {
        let list = [ignored("keepass.exe")];
        let keepass = Some(r"C:\Program Files\KeePass\KeePass.exe");
        let other = Some(r"C:\Windows\notepad.exe");
        assert!(is_ignored(&list, &[keepass, other]));
        assert!(is_ignored(&list, &[None, keepass]));
        assert!(!is_ignored(&list, &[other, None]));
        assert!(!is_ignored(&[], &[keepass, keepass]));
    }

    #[test]
    fn programs_are_listed_once_with_the_chosen_ones_first() {
        let entry = |p: &str, n: &str| (p.to_string(), n.to_string());
        let list = choices(
            &[ignored("zed.exe")],
            [
                entry("notepad.exe", "Notepad help"),
                entry("notepad.exe", "Notepad"),
                entry("zed.exe", "Zed"),
                entry("chrome.exe", "Google Chrome"),
            ]
            .into_iter(),
        );
        let names: Vec<_> = list.iter().map(|a| (a.name.as_str(), a.ignored)).collect();
        assert_eq!(
            names,
            [("Zed", true), ("Google Chrome", false), ("Notepad", false)]
        );
    }
}
