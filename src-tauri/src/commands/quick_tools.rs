//! Window layouts, emoji, volume, brightness and answers about this PC.

use crate::commands::clipboard::{launcher_handle, paste_content};
use crate::commands::launcher::PreviousWindow;
use crate::commands::launcher_tools::switched_off;
use crate::commands::quick_search::{OpenWindowDto, describe_window, parse_window_id};
use crate::commands::settings::{SettingsDto, notify};
use crate::core::FileSearchStore;
use crate::core::clipboard_history::ClipContent;
use crate::core::settings::{PipOutfit, SettingsStore};
use crate::core::window_layout::resolve_layout;
use crate::error::{DomainError, IpcErrorDto};
use crate::platform::WindowsSystemProvider;
use crate::state::AppState;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};

const MAX_PRIVATE_CHARS: usize = 200;
const MAX_LINK_CHARS: usize = 1000;

pub(super) fn check_enabled(settings: &SettingsStore) -> Result<(), DomainError> {
    if settings.get()?.quick_tools {
        Ok(())
    } else {
        Err(switched_off())
    }
}

/// The window the user was in when the launcher opened, if it can be moved.
#[tauri::command(async)]
pub fn get_previous_window(
    state: State<'_, AppState>,
    previous: State<'_, PreviousWindow>,
) -> Result<Option<OpenWindowDto>, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot()?;
    Ok(crate::platform::list_open_windows()
        .into_iter()
        .find(|window| window.handle == previous.get())
        .map(|window| describe_window(&apps, window)))
}

#[tauri::command(async)]
pub fn move_window(
    settings: State<'_, SettingsStore>,
    window_id: String,
    layout: String,
) -> Result<(), IpcErrorDto> {
    check_enabled(&settings)?;
    let layout = resolve_layout(&layout)?;
    let (handle, process_id) = parse_window_id(&window_id)?;
    Ok(crate::platform::move_window(handle, process_id, layout)?)
}

/// Keeps a window above the others, or stops doing so.
#[tauri::command(async)]
pub fn set_window_on_top(
    settings: State<'_, SettingsStore>,
    window_id: String,
    on_top: bool,
) -> Result<(), IpcErrorDto> {
    check_enabled(&settings)?;
    let (handle, process_id) = parse_window_id(&window_id)?;
    Ok(crate::platform::set_on_top(handle, process_id, on_top)?)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MusicDto {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    /// Name of the player, when it is known.
    pub player: Option<String>,
    pub position_ms: Option<u64>,
    pub length_ms: Option<u64>,
}

/// A player's name from its Windows ID: the app in the catalog, else the program's name.
fn player_name(apps: &[crate::models::DiscoveredApplication], id: &str) -> Option<String> {
    let id = id.to_lowercase();
    let program = id.strip_suffix(".exe");
    let known = apps.iter().find(|app| {
        let is_package = app
            .package_aumid
            .as_ref()
            .is_some_and(|a| a.to_lowercase() == id);
        let target = app.target_path.as_ref().map(|t| t.to_lowercase());
        is_package || (program.is_some() && target.is_some_and(|t| t.ends_with(&format!("\\{id}"))))
    });
    // Browsers that are not installed for everyone have IDs such as "Firefox-308046B0AF4A39CB".
    known
        .map(|app| app.display_name.clone())
        .or_else(|| program.map(str::to_string))
}

/// What is playing, read because the user typed "music". `null` when no player is open.
#[tauri::command(async)]
pub fn get_music(
    state: State<'_, AppState>,
    settings: State<'_, SettingsStore>,
) -> Result<Option<MusicDto>, IpcErrorDto> {
    check_enabled(&settings)?;
    let (_, apps) = state.catalog_snapshot()?;
    Ok(crate::platform::current_music().map(|m| MusicDto {
        player: player_name(&apps, &m.player),
        position_ms: m.position_ms,
        length_ms: m.length_ms,
        title: m.title,
        artist: m.artist,
        playing: m.playing,
    }))
}

/// Cover of the current song as a picture file; empty when there is none.
#[tauri::command(async)]
pub fn get_music_picture(
    settings: State<'_, SettingsStore>,
) -> Result<tauri::ipc::Response, IpcErrorDto> {
    check_enabled(&settings)?;
    let picture = crate::platform::music_picture().unwrap_or_default();
    Ok(tauri::ipc::Response::new(picture))
}

/// "play-pause", "next" or "previous".
#[tauri::command(async)]
pub fn control_music(
    settings: State<'_, SettingsStore>,
    action: String,
) -> Result<(), IpcErrorDto> {
    use crate::platform::MusicAction;
    check_enabled(&settings)?;
    let action = match action.as_str() {
        "play-pause" => MusicAction::PlayPause,
        "next" => MusicAction::Next,
        "previous" => MusicAction::Previous,
        _ => return Err(DomainError::InvalidInput("Unknown control.".to_string()).into()),
    };
    Ok(crate::platform::control_music(action)?)
}

/// An emoji is a few characters, none of which can be typed as a command.
fn is_emoji(text: &str) -> bool {
    (1..=12).contains(&text.chars().count())
        && text.chars().all(|c| {
            matches!(u32::from(c),
                0xA9 | 0xAE | 0x200D | 0x203C..=0x3299 | 0xFE0F | 0x1F000..=0x1FAFF)
        })
}

/// Closes the launcher and pastes an emoji into the window the user came from.
#[tauri::command(async)]
pub fn paste_emoji<R: Runtime>(app: AppHandle<R>, emoji: String) -> Result<bool, IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    if !is_emoji(&emoji) {
        return Err(DomainError::InvalidInput("This is not an emoji.".to_string()).into());
    }
    Ok(paste_content(app, &ClipContent::Text(emoji))?)
}

/// Copies a new password so that clipboard histories don't remember it.
#[tauri::command(async)]
pub fn copy_private_text<R: Runtime>(app: AppHandle<R>, text: String) -> Result<(), IpcErrorDto> {
    let length = text.chars().count();
    if length == 0 || length > MAX_PRIVATE_CHARS || text.chars().any(char::is_control) {
        return Err(DomainError::InvalidInput("This can't be copied.".to_string()).into());
    }
    Ok(crate::platform::write_private_text(
        launcher_handle(&app)?,
        &text,
    )?)
}

/// `text` when it is one web address and nothing else.
fn as_link(text: &str) -> Option<String> {
    let text = text.trim();
    let lower = text.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))?;
    let is_link = !rest.is_empty()
        && text.chars().count() <= MAX_LINK_CHARS
        && !text.contains(|c: char| c.is_whitespace() || c.is_control());
    is_link.then(|| text.to_string())
}

/// The link that is on the clipboard now, read once because the user typed "qr". Other copied
/// text is not returned.
#[tauri::command(async)]
pub fn get_copied_link<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    let text = crate::platform::read_clipboard_text(launcher_handle(&app)?);
    Ok(text.as_deref().and_then(as_link))
}

/// In percent; `null` when this PC can't tell.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct LevelsDto {
    pub volume: Option<u8>,
    pub brightness: Option<u8>,
}

#[tauri::command(async)]
pub fn get_levels<R: Runtime>(app: AppHandle<R>) -> Result<LevelsDto, IpcErrorDto> {
    Ok(LevelsDto {
        volume: crate::platform::volume(),
        brightness: crate::platform::brightness(launcher_handle(&app)?),
    })
}

/// Sets "volume" or "brightness" to a percentage.
#[tauri::command(async)]
pub fn set_level<R: Runtime>(
    app: AppHandle<R>,
    level: String,
    percent: u8,
) -> Result<(), IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    if percent > 100 {
        return Err(DomainError::InvalidInput("Use a number from 0 to 100.".to_string()).into());
    }
    match level.as_str() {
        "volume" => crate::platform::set_volume(percent)?,
        "brightness" => crate::platform::set_brightness(launcher_handle(&app)?, percent)?,
        _ => return Err(DomainError::InvalidInput("Unknown control.".to_string()).into()),
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatteryDto {
    pub percent: u8,
    pub plugged_in: bool,
    pub minutes_left: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FreeSpaceDto {
    /// Drive such as "C:".
    pub drive: String,
    pub available_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PcFactsDto {
    /// `null` without a battery.
    pub battery: Option<BatteryDto>,
    pub drives: Vec<FreeSpaceDto>,
    /// Address on the local network; `null` when not connected.
    pub network_address: Option<String>,
}

#[tauri::command(async)]
pub fn get_pc_facts() -> PcFactsDto {
    PcFactsDto {
        battery: crate::platform::battery().map(|b| BatteryDto {
            percent: b.percent,
            plugged_in: b.plugged_in,
            minutes_left: b.minutes_left,
        }),
        drives: WindowsSystemProvider::query_drives()
            .unwrap_or_default()
            .into_iter()
            .map(|d| FreeSpaceDto {
                drive: d.root_path.trim_end_matches('\\').to_string(),
                available_bytes: d.available_bytes,
                total_bytes: d.total_bytes,
            })
            .collect(),
        network_address: crate::platform::network_address(),
    }
}

/// Path of a catalog app's program. Used here only, never sent to the page.
fn app_program(state: &AppState, application_id: &str) -> Result<std::path::PathBuf, DomainError> {
    state
        .get_application(application_id)?
        .and_then(|app| app.target_path)
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_file())
        .ok_or_else(|| {
            DomainError::NotFound("The program file of this app is not available.".to_string())
        })
}

#[tauri::command(async)]
pub fn show_app_in_folder(
    state: State<'_, AppState>,
    application_id: String,
) -> Result<(), IpcErrorDto> {
    let program = app_program(&state, &application_id)?;
    Ok(crate::platform::show_in_folder(&program)?)
}

fn copy_path<R: Runtime>(app: &AppHandle<R>, path: &std::path::Path) -> Result<(), DomainError> {
    let text = ClipContent::Text(path.to_string_lossy().into_owned());
    crate::platform::write_clipboard(launcher_handle(app)?, &text)
}

#[tauri::command(async)]
pub fn copy_app_path<R: Runtime>(
    app: AppHandle<R>,
    application_id: String,
) -> Result<(), IpcErrorDto> {
    let program = app_program(&app.state::<AppState>(), &application_id)?;
    Ok(copy_path(&app, &program)?)
}

#[tauri::command(async)]
pub fn copy_file_path<R: Runtime>(app: AppHandle<R>, file_id: String) -> Result<(), IpcErrorDto> {
    let path = app.state::<FileSearchStore>().resolve(&file_id)?;
    Ok(copy_path(&app, &path)?)
}

/// Copies the file or folder itself, to paste it in a folder or an email.
#[tauri::command(async)]
pub fn copy_file<R: Runtime>(app: AppHandle<R>, file_id: String) -> Result<(), IpcErrorDto> {
    let path = app.state::<FileSearchStore>().resolve(&file_id)?;
    Ok(crate::platform::write_file(launcher_handle(&app)?, &path)?)
}

#[tauri::command]
pub fn set_workspaces<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.workspaces = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_pip_outfit<R: Runtime>(
    app: AppHandle<R>,
    outfit: PipOutfit,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.pip_outfit = outfit)?;
    notify(&app)
}

/// Remembers that the welcome tour is over, or shows it again.
#[tauri::command]
pub fn set_tour_done<R: Runtime>(
    app: AppHandle<R>,
    done: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.tour_done = done)?;
    notify(&app)
}

#[tauri::command]
pub fn set_conversions<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.conversions = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_quick_tools<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.quick_tools = enabled)?;
    notify(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_emoji_can_be_pasted_as_emoji() {
        for emoji in ["🥳", "❤️", "👩‍💻", "©️", "🏴‍☠️", "✈️"] {
            assert!(is_emoji(emoji), "{emoji}");
        }
        for text in ["", "a", "🥳 rm", "🥳\n", "\u{202E}", &"🥳".repeat(13)] {
            assert!(!is_emoji(text), "{text:?}");
        }
    }

    #[test]
    fn only_a_copied_link_is_read() {
        assert_eq!(
            as_link(" https://example.com/a?b=c \r\n").as_deref(),
            Some("https://example.com/a?b=c")
        );
        for text in [
            "hunter2",
            "see https://example.com",
            "https://",
            "https://a b",
            "file:///C:/x",
            "javascript:alert(1)",
        ] {
            assert_eq!(as_link(text), None, "{text}");
        }
    }
}
