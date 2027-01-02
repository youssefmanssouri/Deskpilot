//! Commands behind the quick launcher's file, window and Windows-settings results.
//!
//! The launcher page only ever sends a query or an ID. Paths, window handles and `ms-settings:`
//! addresses are looked up and checked here. All commands run on a worker thread (`async`).

use crate::core::file_search::{FileResultDto, FileSearchStore};
use crate::core::windows_settings::settings_page_uri;
use crate::error::{DomainError, IpcErrorDto};
use crate::models::DiscoveredApplication;
use crate::state::AppState;
use serde::Serialize;
use std::path::Path;
use tauri::State;

const MAX_FILE_RESULTS: usize = 6;

/// An open window as the UI sees it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenWindowDto {
    pub id: String,
    pub title: String,
    pub app_name: Option<String>,
    /// Catalog ID of the program, when it is a known app, so its icon can be shown.
    pub application_id: Option<String>,
    /// It stays above the other windows.
    pub on_top: bool,
}

fn window_id(handle: usize, process_id: u32) -> String {
    format!("win_{handle:x}_{process_id:x}")
}

pub(super) fn parse_window_id(id: &str) -> Result<(usize, u32), DomainError> {
    let invalid = || DomainError::InvalidInput("Invalid window identifier.".to_string());
    let (handle, process_id) = id
        .strip_prefix("win_")
        .and_then(|rest| rest.split_once('_'))
        .ok_or_else(invalid)?;
    let parsed = (
        usize::from_str_radix(handle, 16).map_err(|_| invalid())?,
        u32::from_str_radix(process_id, 16).map_err(|_| invalid())?,
    );
    // Only the exact form produced by `window_id` is accepted.
    if window_id(parsed.0, parsed.1) == id {
        Ok(parsed)
    } else {
        Err(invalid())
    }
}

/// Program name to show when the program is not in the catalog, e.g. "notepad".
/// Store apps run inside a Windows host process whose name would only confuse.
fn fallback_app_name(program: &str) -> Option<String> {
    let stem = Path::new(program).file_stem()?.to_str()?;
    (!stem.eq_ignore_ascii_case("ApplicationFrameHost")).then(|| stem.to_string())
}

/// Name of a program to show: its name in the catalog, else its file name.
pub(super) fn program_name(apps: &[DiscoveredApplication], program: &str) -> Option<String> {
    find_app(apps, program)
        .map(|app| app.display_name.clone())
        .or_else(|| fallback_app_name(program))
}

fn find_app<'a>(
    apps: &'a [DiscoveredApplication],
    program: &str,
) -> Option<&'a DiscoveredApplication> {
    apps.iter().find(|a| {
        a.target_path
            .as_deref()
            .is_some_and(|t| t.eq_ignore_ascii_case(program))
    })
}

/// Reads the personal folders again if the index is missing or old. Called when the launcher
/// opens; does nothing when file search is switched off.
#[tauri::command(async)]
pub fn refresh_file_index(files: State<'_, FileSearchStore>) {
    files.refresh(crate::platform::personal_folders);
}

#[tauri::command(async)]
pub fn search_files(files: State<'_, FileSearchStore>, query: String) -> Vec<FileResultDto> {
    files.search(&query, MAX_FILE_RESULTS, crate::platform::is_safe_to_open)
}

/// Opens a folder, or a file with its default app. Programs and scripts are refused.
#[tauri::command(async)]
pub fn open_file(files: State<'_, FileSearchStore>, file_id: String) -> Result<(), IpcErrorDto> {
    let path = files.resolve(&file_id).map_err(IpcErrorDto::from)?;
    crate::platform::open_path(&path).map_err(IpcErrorDto::from)
}

#[tauri::command(async)]
pub fn show_file_in_folder(
    files: State<'_, FileSearchStore>,
    file_id: String,
) -> Result<(), IpcErrorDto> {
    let path = files.resolve(&file_id).map_err(IpcErrorDto::from)?;
    crate::platform::show_in_folder(&path).map_err(IpcErrorDto::from)
}

#[tauri::command(async)]
pub fn list_open_windows(state: State<'_, AppState>) -> Result<Vec<OpenWindowDto>, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot().map_err(IpcErrorDto::from)?;
    Ok(crate::platform::list_open_windows()
        .into_iter()
        .map(|window| describe_window(&apps, window))
        .collect())
}

pub(super) fn describe_window(
    apps: &[DiscoveredApplication],
    window: crate::platform::OpenWindow,
) -> OpenWindowDto {
    let program = window.program.as_deref();
    // By the program that made the window, so Store apps are found too.
    let application_id = crate::platform::app_of_process(window.process_id)
        .and_then(|front| super::screen_time::find_app(apps, &front));
    OpenWindowDto {
        id: window_id(window.handle, window.process_id),
        app_name: program.and_then(|program| program_name(apps, program)),
        application_id,
        on_top: crate::platform::is_on_top(window.handle),
        title: window.title,
    }
}

#[tauri::command(async)]
pub fn switch_to_window(window_id: String) -> Result<(), IpcErrorDto> {
    let (handle, process_id) = parse_window_id(&window_id).map_err(IpcErrorDto::from)?;
    if crate::platform::switch_to_window(handle, process_id) {
        Ok(())
    } else {
        Err(IpcErrorDto::from(DomainError::NotFound(
            "This window has been closed.".to_string(),
        )))
    }
}

#[tauri::command(async)]
pub fn open_windows_setting(page_id: String) -> Result<(), IpcErrorDto> {
    let uri = settings_page_uri(&page_id).ok_or_else(|| {
        IpcErrorDto::from(DomainError::InvalidInput(
            "Unknown Windows settings page.".to_string(),
        ))
    })?;
    crate::platform::open_settings_page(uri).map_err(IpcErrorDto::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_ids_round_trip_and_reject_other_text() {
        assert_eq!(parse_window_id(&window_id(0x1a2b, 77)), Ok((0x1a2b, 77)));
        for bad in [
            "",
            "win_",
            "win_1",
            "win_1_2_3",
            "win_01_2",
            "win_+1_2",
            "win_G_1",
            "1_2",
        ] {
            assert!(parse_window_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn fallback_name_hides_the_store_app_host() {
        assert_eq!(
            fallback_app_name(r"C:\Windows\notepad.exe").as_deref(),
            Some("notepad")
        );
        assert_eq!(
            fallback_app_name(r"C:\Windows\System32\ApplicationFrameHost.exe"),
            None
        );
    }
}
