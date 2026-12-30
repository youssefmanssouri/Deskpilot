//! PC commands and web search of the quick launcher. The page sends an ID from a fixed list, and
//! for a web search the typed words; what happens with them is decided in `core`.

use crate::commands::clipboard::launcher_handle;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::pc_commands::resolve_command;
use crate::core::settings::{LanguagePreference, SettingsStore};
use crate::core::web_search::{SearchEngine, search_url};
use crate::error::{DomainError, IpcErrorDto};
use tauri::{AppHandle, Manager, Runtime, State};

pub(super) fn switched_off() -> DomainError {
    DomainError::PermissionDenied("This is switched off in Settings.".to_string())
}

/// Runs a PC command. Commands that close apps or delete something are refused unless
/// `confirmed`, which the page sets only after the user answered its question.
#[tauri::command(async)]
pub fn run_pc_command<R: Runtime>(
    app: AppHandle<R>,
    command_id: String,
    confirmed: bool,
) -> Result<(), IpcErrorDto> {
    if !app.state::<SettingsStore>().get()?.pc_commands {
        return Err(switched_off().into());
    }
    let command = resolve_command(&command_id, confirmed)?;
    Ok(crate::platform::run_pc_command(
        command,
        launcher_handle(&app)?,
    )?)
}

/// Opens a search for `words` in the user's browser.
#[tauri::command(async)]
pub fn search_web(
    settings: State<'_, SettingsStore>,
    site: String,
    words: String,
) -> Result<(), IpcErrorDto> {
    let settings = settings.get()?;
    if !settings.web_search {
        return Err(switched_off().into());
    }
    let french = match settings.language {
        LanguagePreference::Fr => true,
        LanguagePreference::En => false,
        LanguagePreference::System => crate::platform::windows_is_french(),
    };
    let url = search_url(&site, &words, settings.search_engine, french)?;
    Ok(crate::platform::open_web_page(&url)?)
}

#[tauri::command]
pub fn set_pc_commands<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.pc_commands = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_web_search<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.web_search = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_search_engine<R: Runtime>(
    app: AppHandle<R>,
    engine: SearchEngine,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.search_engine = engine)?;
    notify(&app)
}
