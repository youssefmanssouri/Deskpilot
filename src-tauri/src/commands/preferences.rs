use crate::core::app_preferences::{AppPreference, AppPreferencesStore, PreferenceChange};
use crate::error::IpcErrorDto;
use crate::state::AppState;
use tauri::State;

fn change(
    state: &AppState,
    preferences: &AppPreferencesStore,
    application_id: &str,
    change: PreferenceChange,
) -> Result<Vec<AppPreference>, IpcErrorDto> {
    // The stored name comes from the catalog, never from the page.
    let app = state
        .get_application(application_id)
        .map_err(IpcErrorDto::from)?;
    let name = app.as_ref().map(|a| a.display_name.as_str());
    preferences
        .change(application_id, name, change)
        .map_err(IpcErrorDto::from)
}

/// Pinned, hidden and aliased apps. Entries hold only an application id, its display name and
/// those choices (no paths or arguments).
#[tauri::command]
pub fn get_app_preferences(
    preferences: State<'_, AppPreferencesStore>,
) -> Result<Vec<AppPreference>, IpcErrorDto> {
    preferences.list().map_err(IpcErrorDto::from)
}

#[tauri::command]
pub fn set_app_pinned(
    state: State<'_, AppState>,
    preferences: State<'_, AppPreferencesStore>,
    application_id: String,
    pinned: bool,
) -> Result<Vec<AppPreference>, IpcErrorDto> {
    change(
        &state,
        &preferences,
        &application_id,
        PreferenceChange::Pinned(pinned),
    )
}

#[tauri::command]
pub fn set_app_hidden(
    state: State<'_, AppState>,
    preferences: State<'_, AppPreferencesStore>,
    application_id: String,
    hidden: bool,
) -> Result<Vec<AppPreference>, IpcErrorDto> {
    change(
        &state,
        &preferences,
        &application_id,
        PreferenceChange::Hidden(hidden),
    )
}

/// Sets an app's search alias; `None` or a blank alias removes it.
#[tauri::command]
pub fn set_app_alias(
    state: State<'_, AppState>,
    preferences: State<'_, AppPreferencesStore>,
    application_id: String,
    alias: Option<String>,
) -> Result<Vec<AppPreference>, IpcErrorDto> {
    change(
        &state,
        &preferences,
        &application_id,
        PreferenceChange::Alias(alias),
    )
}
