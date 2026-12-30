//! Saved texts, workspaces and notes of the quick launcher.
//!
//! The page sends IDs, words and names. It never gets the path of a folder, and a folder can only
//! be added through Windows' own dialog.

use crate::commands::applications::{launch_application_impl, now_unix_ms, record_launch};
use crate::commands::clipboard::{launcher_handle, paste_content};
use crate::commands::launcher_tools::switched_off;
use crate::core::LaunchHistoryStore;
use crate::core::clipboard_history::ClipContent;
use crate::core::launcher_items::{
    LauncherItems, LauncherItemsStore, Note, Reminder, Repeat, Site, Snippet, WorkspaceItem,
};
use crate::core::settings::SettingsStore;
use crate::error::{DomainError, IpcErrorDto};
use crate::state::AppState;
use crate::tray::MAIN_WINDOW_LABEL;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceItemKind {
    App,
    Folder,
}

/// Part of a workspace as the page sees it: without the path of a folder.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceItemDto {
    pub kind: WorkspaceItemKind,
    pub id: String,
    pub name: String,
}

impl From<WorkspaceItem> for WorkspaceItemDto {
    fn from(item: WorkspaceItem) -> Self {
        let (kind, id, name) = match item {
            WorkspaceItem::App { id, name } => (WorkspaceItemKind::App, id, name),
            WorkspaceItem::Folder { id, name, .. } => (WorkspaceItemKind::Folder, id, name),
        };
        Self { kind, id, name }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDto {
    pub id: String,
    pub word: String,
    pub name: String,
    pub items: Vec<WorkspaceItemDto>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LauncherItemsDto {
    pub snippets: Vec<Snippet>,
    pub workspaces: Vec<WorkspaceDto>,
    pub notes: Vec<Note>,
    pub sites: Vec<Site>,
    pub reminders: Vec<Reminder>,
}

impl From<LauncherItems> for LauncherItemsDto {
    fn from(items: LauncherItems) -> Self {
        Self {
            snippets: items.snippets,
            workspaces: items
                .workspaces
                .into_iter()
                .map(|w| WorkspaceDto {
                    id: w.id,
                    word: w.word,
                    name: w.name,
                    items: w.items.into_iter().map(WorkspaceItemDto::from).collect(),
                })
                .collect(),
            notes: items.notes,
            sites: items.sites,
            reminders: items.reminders,
        }
    }
}

#[tauri::command(async)]
pub fn get_launcher_items(
    items: State<'_, LauncherItemsStore>,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    Ok(items.list()?.into())
}

/// Adds a text, or changes the one with `id`. Every change returns the updated items.
#[tauri::command(async)]
pub fn save_snippet(
    items: State<'_, LauncherItemsStore>,
    id: Option<String>,
    word: String,
    name: String,
    text: String,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    Ok(items
        .save_snippet(id.as_deref(), &word, &name, &text)?
        .into())
}

/// `item_ids` are catalog IDs of apps and IDs of folders, in the order they open.
#[tauri::command(async)]
pub fn save_workspace(
    state: State<'_, AppState>,
    items: State<'_, LauncherItemsStore>,
    id: Option<String>,
    word: String,
    name: String,
    item_ids: Vec<String>,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    // The stored name comes from the catalog, never from the page.
    let app_name = |id: &str| Some(state.get_application(id).ok()??.display_name);
    Ok(items
        .save_workspace(id.as_deref(), &word, &name, &item_ids, app_name)?
        .into())
}

#[tauri::command(async)]
pub fn add_note(
    items: State<'_, LauncherItemsStore>,
    text: String,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    Ok(items.add_note(&text, now_unix_ms())?.into())
}

/// Adds a website, or changes the one with `id`.
#[tauri::command(async)]
pub fn save_site(
    items: State<'_, LauncherItemsStore>,
    id: Option<String>,
    word: String,
    name: String,
    url: String,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    Ok(items.save_site(id.as_deref(), &word, &name, &url)?.into())
}

/// Opens a saved website in the browser, with the typed words in its address.
#[tauri::command(async)]
pub fn open_site(
    settings: State<'_, SettingsStore>,
    items: State<'_, LauncherItemsStore>,
    id: String,
    words: String,
) -> Result<(), IpcErrorDto> {
    if !settings.get()?.web_search {
        return Err(switched_off().into());
    }
    Ok(crate::platform::open_web_page(
        &items.site_address(&id, &words)?,
    )?)
}

#[tauri::command(async)]
pub fn add_reminder(
    settings: State<'_, SettingsStore>,
    items: State<'_, LauncherItemsStore>,
    text: String,
    due_at_ms: u64,
    repeat: Repeat,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    if !settings.get()?.quick_tools {
        return Err(switched_off().into());
    }
    Ok(items
        .add_reminder(&text, due_at_ms, repeat, now_unix_ms())?
        .into())
}

/// Removes a text, workspace, website, note or reminder.
#[tauri::command(async)]
pub fn remove_launcher_item(
    items: State<'_, LauncherItemsStore>,
    id: String,
) -> Result<LauncherItemsDto, IpcErrorDto> {
    Ok(items.remove(&id)?.into())
}

/// Shows Windows' folder dialog. The folder can then be used in `save_workspace`.
#[tauri::command(async)]
pub fn pick_workspace_folder<R: Runtime>(
    app: AppHandle<R>,
    items: State<'_, LauncherItemsStore>,
) -> Result<Option<WorkspaceItemDto>, IpcErrorDto> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .and_then(|window| window.hwnd().ok())
        .map_or(0, |handle| handle.0 as usize);
    let Some(path) = crate::platform::pick_folder(window)? else {
        return Ok(None);
    };
    Ok(Some(items.add_picked_folder(path)?.into()))
}

/// Closes the launcher and pastes a saved text into the window the user came from.
#[tauri::command(async)]
pub fn paste_snippet<R: Runtime>(
    app: AppHandle<R>,
    items: State<'_, LauncherItemsStore>,
    id: String,
) -> Result<bool, IpcErrorDto> {
    let text = items.snippet(&id)?.text;
    Ok(paste_content(app, &ClipContent::Text(text))?)
}

#[tauri::command(async)]
pub fn copy_snippet<R: Runtime>(
    app: AppHandle<R>,
    items: State<'_, LauncherItemsStore>,
    id: String,
) -> Result<(), IpcErrorDto> {
    let text = items.snippet(&id)?.text;
    let window = launcher_handle(&app)?;
    Ok(crate::platform::write_clipboard(
        window,
        &ClipContent::Text(text),
    )?)
}

/// Opens one part of a workspace, so the page can show each step and stop in between. Returns
/// true when the app was already open and its window was brought to the front instead.
#[tauri::command(async)]
pub fn open_workspace_item(
    state: State<'_, AppState>,
    settings: State<'_, SettingsStore>,
    history: State<'_, LaunchHistoryStore>,
    items: State<'_, LauncherItemsStore>,
    id: String,
    index: usize,
) -> Result<bool, IpcErrorDto> {
    if !settings.get()?.workspaces {
        return Err(switched_off().into());
    }
    match items.workspace_item(&id, index)? {
        WorkspaceItem::Folder { path, .. } => {
            if !path.is_dir() {
                return Err(
                    DomainError::NotFound("This folder is no longer there.".to_string()).into(),
                );
            }
            crate::platform::open_path(&path)?;
            Ok(false)
        }
        WorkspaceItem::App { id, .. } => {
            if show_open_window(&state, &id)? {
                return Ok(true);
            }
            launch_application_impl(&state, &id)?;
            record_launch(&state, &history, &id, now_unix_ms());
            Ok(false)
        }
    }
}

/// Brings the app to the front when one of its windows is open.
fn show_open_window(state: &AppState, application_id: &str) -> Result<bool, DomainError> {
    let Some(app) = state.get_application(application_id)? else {
        return Ok(false);
    };
    // With arguments, one program can be several things: a web app, a console with its own setup.
    let has_arguments = app.shortcut.is_some_and(|s| s.arguments.is_some());
    let Some(program) = app.target_path.filter(|_| !has_arguments) else {
        return Ok(false);
    };
    let window = crate::platform::list_open_windows().into_iter().find(|w| {
        w.program
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case(&program))
    });
    Ok(window.is_some_and(|w| crate::platform::switch_to_window(w.handle, w.process_id)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn the_page_never_gets_the_path_of_a_folder() {
        let store = LauncherItemsStore::in_memory();
        let path = PathBuf::from("private-place").join("Projects");
        let folder = WorkspaceItemDto::from(store.add_picked_folder(path).unwrap());
        assert_eq!(folder.name, "Projects");
        let items = store
            .save_workspace(None, "work", "Work", &[folder.id], |_| None)
            .unwrap();
        let json = serde_json::to_string(&LauncherItemsDto::from(items)).unwrap();
        assert!(json.contains(r#""kind":"folder""#));
        assert!(!json.contains("private-place") && !json.contains("path"));
    }
}
