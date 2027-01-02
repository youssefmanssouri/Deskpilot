//! User settings, stored in `settings.json` in DeskPilot's app-data folder.
//!
//! - Only preferences are stored: theme, launch-history switch, launcher shortcut and the
//!   glass effect. "Start with Windows" is not stored here: Windows itself (DeskPilot's
//!   value in the current user's Run key) is the source of truth.
//! - The file is treated as untrusted: each field is read on its own, and a missing or
//!   invalid field falls back to its default instead of discarding the whole file.
//! - No Tauri or Windows dependencies, so it is unit-testable on any platform.

use crate::core::ApplicationLauncherService;
use crate::core::auto_close::{DEFAULT_HOURS, HOURS};
use crate::core::persistence::write_atomic;
use crate::core::reminders::{DEFAULT_STORAGE_PERCENT, STORAGE_PERCENTS};
use crate::core::web_search::SearchEngine;
use crate::error::DomainError;
use crate::security::InputGuard;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::{fmt, io};

/// File name inside the app-data directory.
pub const SETTINGS_FILE_NAME: &str = "settings.json";

/// Default launcher shortcut (canonical form, parsed by tauri-plugin-global-shortcut).
pub const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+Space";

const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    /// Follow the Windows app theme.
    #[default]
    System,
    Light,
    Dark,
}

/// Interface language. The texts live in the frontend; the backend only needs this for the tray.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum LanguagePreference {
    /// Follow the Windows display language.
    #[default]
    System,
    En,
    Fr,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: ThemePreference,
    pub history_enabled: bool,
    /// Canonical shortcut, e.g. "Ctrl+Alt+Space" or "Ctrl+Super+K".
    pub launcher_shortcut: String,
    /// Translucent cards over a coloured background, drawn by the frontend. On by default since
    /// v0.7. Saved under a new name because older versions wrote `glassEffect: false`, their
    /// default, for every user.
    #[serde(rename = "glassLook")]
    pub glass_effect: bool,
    /// Also list packaged (Microsoft Store / MSIX) apps. On by default since v0.5. Saved under a
    /// new name because v0.2-v0.4 wrote `storeApps: false`, their default, for every user.
    #[serde(rename = "microsoftStoreApps")]
    pub store_apps: bool,
    pub language: LanguagePreference,
    /// Find files and folders by name in the quick launcher.
    pub file_search: bool,
    /// Ask GitHub regularly whether there is a newer DeskPilot.
    pub check_updates: bool,
    /// Remember what is copied. Off until the user turns it on.
    pub clipboard_history: bool,
    /// Programs whose copies are never remembered.
    pub clipboard_ignored: Vec<IgnoredProgram>,
    /// Lock, sleep, restart and similar commands in the quick launcher.
    pub pc_commands: bool,
    /// Offer to search the web from the quick launcher.
    pub web_search: bool,
    pub search_engine: SearchEngine,
    /// Words that open several apps at once in the quick launcher.
    pub workspaces: bool,
    /// Convert units in the quick launcher.
    pub conversions: bool,
    /// Window layouts, emoji, timers, notes, QR codes, volume, time and passwords.
    pub quick_tools: bool,
    /// Find browser bookmarks in the quick launcher.
    pub bookmarks: bool,
    /// Find, install and update apps with winget in the quick launcher.
    pub app_installs: bool,
    /// Show the selected picture or document in the quick launcher.
    pub file_previews: bool,
    /// What Pip wears.
    pub pip_outfit: PipOutfit,
    /// Pip draws the logo when DeskPilot opens.
    pub opening_animation: bool,
    /// The page where Pip answers questions.
    pub ask_pip: bool,
    /// Questions go to Pip's online service. Off until the user turns it on.
    pub ask_pip_online: bool,
    /// The service is also told which settings are on.
    pub ask_pip_settings: bool,
    /// Count how long each app is in front.
    pub screen_time: bool,
    /// Windows notification when there is a newer DeskPilot.
    pub update_alerts: bool,
    /// Look for updates of other apps, and tell about them in a Windows notification.
    pub app_update_alerts: bool,
    /// Windows notification when a drive has less than this left.
    pub storage_alerts: bool,
    pub storage_alert_percent: u8,
    /// Count which apps use the battery.
    pub battery_use: bool,
    /// Windows notification when one app drains the battery.
    pub battery_alerts: bool,
    /// Have Microsoft Defender check each finished download.
    pub check_downloads: bool,
    /// Close apps nobody uses. Off until the user turns it on.
    pub auto_close: bool,
    pub auto_close_hours: u8,
    /// Ids of apps that are never closed.
    pub kept_open: Vec<String>,
    /// The welcome tour was seen or skipped.
    pub tour_done: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum PipOutfit {
    #[default]
    Aviator,
    Party,
    Captain,
    Winter,
    Royal,
    Astronaut,
}

/// A program chosen under "Never remember from".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IgnoredProgram {
    /// File name in lower case, e.g. "notepad.exe". Never a path.
    pub program: String,
    pub name: String,
}

pub const MAX_IGNORED_PROGRAMS: usize = 200;
pub const MAX_KEPT_OPEN: usize = 200;

/// Lower-case file name of a program, or `None` when `name` is not a plain `.exe` file name.
pub fn normalize_program_name(name: &str) -> Option<String> {
    let name = name.to_lowercase();
    let plain = name.len() <= 255
        && name.len() > ".exe".len()
        && name.ends_with(".exe")
        && !name.contains(|c: char| c.is_control() || r#"\/:*?"<>|"#.contains(c));
    plain.then_some(name)
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: ThemePreference::System,
            history_enabled: true,
            launcher_shortcut: DEFAULT_SHORTCUT.to_string(),
            glass_effect: true,
            store_apps: true,
            language: LanguagePreference::System,
            file_search: true,
            check_updates: true,
            clipboard_history: false,
            clipboard_ignored: Vec::new(),
            pc_commands: true,
            web_search: true,
            search_engine: SearchEngine::default(),
            workspaces: true,
            conversions: true,
            quick_tools: true,
            bookmarks: true,
            app_installs: true,
            file_previews: true,
            pip_outfit: PipOutfit::default(),
            opening_animation: true,
            ask_pip: true,
            ask_pip_online: false,
            ask_pip_settings: true,
            screen_time: true,
            update_alerts: true,
            app_update_alerts: true,
            storage_alerts: true,
            storage_alert_percent: DEFAULT_STORAGE_PERCENT,
            battery_use: true,
            battery_alerts: true,
            check_downloads: true,
            auto_close: false,
            auto_close_hours: DEFAULT_HOURS,
            kept_open: Vec::new(),
            tour_done: false,
        }
    }
}

/// Reads settings from a parsed JSON value, field by field. Anything missing or invalid
/// keeps its default, so one bad value never resets the others.
pub fn settings_from_json(value: &Value) -> Settings {
    let mut s = Settings::default();
    let Some(obj) = value.get("settings").and_then(Value::as_object) else {
        return s;
    };
    if let Some(theme) = obj
        .get("theme")
        .and_then(|v| serde_json::from_value::<ThemePreference>(v.clone()).ok())
    {
        s.theme = theme;
    }
    if let Some(b) = obj.get("historyEnabled").and_then(Value::as_bool) {
        s.history_enabled = b;
    }
    if let Some(shortcut) = obj
        .get("launcherShortcut")
        .and_then(Value::as_str)
        .and_then(|raw| normalize_shortcut(raw).ok())
    {
        s.launcher_shortcut = shortcut;
    }
    if let Some(b) = obj.get("glassLook").and_then(Value::as_bool) {
        s.glass_effect = b;
    }
    if let Some(b) = obj.get("microsoftStoreApps").and_then(Value::as_bool) {
        s.store_apps = b;
    }
    if let Some(language) = obj
        .get("language")
        .and_then(|v| serde_json::from_value::<LanguagePreference>(v.clone()).ok())
    {
        s.language = language;
    }
    if let Some(b) = obj.get("fileSearch").and_then(Value::as_bool) {
        s.file_search = b;
    }
    if let Some(b) = obj.get("checkUpdates").and_then(Value::as_bool) {
        s.check_updates = b;
    }
    if let Some(b) = obj.get("clipboardHistory").and_then(Value::as_bool) {
        s.clipboard_history = b;
    }
    if let Some(list) = obj.get("clipboardIgnored").and_then(Value::as_array) {
        s.clipboard_ignored = list
            .iter()
            .filter_map(|v| serde_json::from_value::<IgnoredProgram>(v.clone()).ok())
            .filter(|p| normalize_program_name(&p.program).as_deref() == Some(&p.program))
            .take(MAX_IGNORED_PROGRAMS)
            .collect();
    }
    if let Some(b) = obj.get("pcCommands").and_then(Value::as_bool) {
        s.pc_commands = b;
    }
    if let Some(b) = obj.get("webSearch").and_then(Value::as_bool) {
        s.web_search = b;
    }
    if let Some(engine) = obj
        .get("searchEngine")
        .and_then(|v| serde_json::from_value::<SearchEngine>(v.clone()).ok())
    {
        s.search_engine = engine;
    }
    if let Some(b) = obj.get("workspaces").and_then(Value::as_bool) {
        s.workspaces = b;
    }
    if let Some(b) = obj.get("conversions").and_then(Value::as_bool) {
        s.conversions = b;
    }
    if let Some(b) = obj.get("quickTools").and_then(Value::as_bool) {
        s.quick_tools = b;
    }
    if let Some(b) = obj.get("bookmarks").and_then(Value::as_bool) {
        s.bookmarks = b;
    }
    if let Some(b) = obj.get("appInstalls").and_then(Value::as_bool) {
        s.app_installs = b;
    }
    if let Some(b) = obj.get("filePreviews").and_then(Value::as_bool) {
        s.file_previews = b;
    }
    if let Some(outfit) = obj
        .get("pipOutfit")
        .and_then(|v| serde_json::from_value::<PipOutfit>(v.clone()).ok())
    {
        s.pip_outfit = outfit;
    }
    if let Some(b) = obj.get("openingAnimation").and_then(Value::as_bool) {
        s.opening_animation = b;
    }
    if let Some(b) = obj.get("askPip").and_then(Value::as_bool) {
        s.ask_pip = b;
    }
    if let Some(b) = obj.get("askPipOnline").and_then(Value::as_bool) {
        s.ask_pip_online = b;
    }
    if let Some(b) = obj.get("askPipSettings").and_then(Value::as_bool) {
        s.ask_pip_settings = b;
    }
    if let Some(b) = obj.get("screenTime").and_then(Value::as_bool) {
        s.screen_time = b;
    }
    if let Some(b) = obj.get("updateAlerts").and_then(Value::as_bool) {
        s.update_alerts = b;
    }
    if let Some(b) = obj.get("appUpdateAlerts").and_then(Value::as_bool) {
        s.app_update_alerts = b;
    }
    if let Some(b) = obj.get("storageAlerts").and_then(Value::as_bool) {
        s.storage_alerts = b;
    }
    if let Some(b) = obj.get("batteryUse").and_then(Value::as_bool) {
        s.battery_use = b;
    }
    if let Some(b) = obj.get("batteryAlerts").and_then(Value::as_bool) {
        s.battery_alerts = b;
    }
    if let Some(b) = obj.get("checkDownloads").and_then(Value::as_bool) {
        s.check_downloads = b;
    }
    if let Some(b) = obj.get("autoClose").and_then(Value::as_bool) {
        s.auto_close = b;
    }
    let choice = |name: &str, choices: &[u8]| {
        obj.get(name)
            .and_then(Value::as_u64)
            .and_then(|n| u8::try_from(n).ok())
            .filter(|n| choices.contains(n))
    };
    if let Some(percent) = choice("storageAlertPercent", &STORAGE_PERCENTS) {
        s.storage_alert_percent = percent;
    }
    if let Some(hours) = choice("autoCloseHours", &HOURS) {
        s.auto_close_hours = hours;
    }
    if let Some(list) = obj.get("keptOpen").and_then(Value::as_array) {
        s.kept_open = list
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| InputGuard::validate_application_id(id).is_ok())
            .take(MAX_KEPT_OPEN)
            .map(str::to_string)
            .collect();
    }
    // People who used DeskPilot before there was a tour already know their way around.
    s.tour_done = obj.get("tourDone").and_then(Value::as_bool).unwrap_or(true);
    s
}

/// Validates a shortcut and returns its canonical form ("Ctrl+Alt+Shift+Super+Key").
///
/// Rules (stricter than the plugin's parser on purpose):
/// - Modifiers: Ctrl, Alt, Shift, Win/Super (any order, case-insensitive, no duplicates).
/// - At least one of Ctrl, Alt or Win, so the shortcut never hijacks normal typing.
/// - Exactly one key: A-Z, 0-9, Space or F1-F24.
pub fn normalize_shortcut(input: &str) -> Result<String, DomainError> {
    let invalid = |why: &str| DomainError::InvalidInput(format!("Invalid shortcut: {why}"));
    let tokens: Vec<String> = input
        .split('+')
        .map(|t| t.trim().to_ascii_uppercase())
        .collect();
    if tokens.iter().any(String::is_empty) {
        return Err(invalid("it has an empty part."));
    }

    let (mut ctrl, mut alt, mut shift, mut win) = (false, false, false, false);
    let mut key: Option<String> = None;
    for token in &tokens {
        let flag = match token.as_str() {
            "CTRL" | "CONTROL" => &mut ctrl,
            "ALT" => &mut alt,
            "SHIFT" => &mut shift,
            "WIN" | "SUPER" | "META" => &mut win,
            _ => {
                if key.is_some() {
                    return Err(invalid("use one key plus modifiers."));
                }
                key = Some(canonical_key(token).ok_or_else(|| {
                    invalid("use a letter, a digit, Space or F1-F24 as the key.")
                })?);
                continue;
            }
        };
        if *flag {
            return Err(invalid("a modifier is repeated."));
        }
        *flag = true;
    }
    let key = key.ok_or_else(|| invalid("add a key after the modifiers."))?;
    if !(ctrl || alt || win) {
        return Err(invalid(
            "include Ctrl, Alt or Win so it doesn't block normal typing.",
        ));
    }

    let mut parts: Vec<&str> = Vec::with_capacity(5);
    if ctrl {
        parts.push("Ctrl");
    }
    if alt {
        parts.push("Alt");
    }
    if shift {
        parts.push("Shift");
    }
    if win {
        parts.push("Super");
    }
    parts.push(&key);
    Ok(parts.join("+"))
}

fn canonical_key(token: &str) -> Option<String> {
    if token == "SPACE" {
        return Some("Space".to_string());
    }
    if token.len() == 1 {
        let c = token.chars().next()?;
        if c.is_ascii_uppercase() || c.is_ascii_digit() {
            return Some(c.to_string());
        }
        return None;
    }
    // "F1".."F24" only; rejects "F01", "F25", "F+".
    let n = token.strip_prefix('F')?.parse::<u8>().ok()?;
    ((1..=24).contains(&n) && n.to_string() == token[1..]).then(|| format!("F{n}"))
}

/// Display form of a canonical shortcut: "Super" is shown as "Win" on Windows.
pub fn shortcut_label(canonical: &str) -> String {
    canonical
        .split('+')
        .map(|p| if p == "Super" { "Win" } else { p })
        .collect::<Vec<_>>()
        .join("+")
}

/// Command stored in the Windows startup entry: the executable path in quotes (paths
/// under "Program Files" contain spaces) followed by the argument.
pub fn startup_command(executable: &Path, argument: &str) -> String {
    format!("\"{}\" {}", executable.display(), argument)
}

/// Classification of DeskPilot's optional per-user startup entry (`HKCU\...\Run\DeskPilot`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupState {
    /// Neither the `Run` subkey nor the `DeskPilot` value exists.
    Disabled,
    /// Registered with `"<current_exe>" --autostart` for the active executable.
    Enabled,
    /// Registered in DeskPilot's command format for a different DeskPilot executable path
    /// whose target no longer exists on disk (such as a moved installation).
    Stale,
    /// Registered in DeskPilot's command format for another existing DeskPilot executable.
    OtherInstall,
    /// Entry is malformed, uses an unsupported registry value type, carries unexpected
    /// arguments, or points to an unrelated or disallowed target.
    Unrecognized,
}

/// Explicit future resolution operations on non-active DeskPilot registrations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupResolutionAction {
    UpdateStale,
    ClearStale,
    SwitchToCurrent,
}

/// Raw registry read outcome from a [`StartupRegistry`] store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupRegistryValue {
    /// Strict `REG_SZ` string value.
    String(String),
    /// Non-`REG_SZ` value type (such as `REG_DWORD`, `REG_EXPAND_SZ`, `REG_BINARY`) or invalid UTF-16.
    UnsupportedType,
}

/// Errors produced when inspecting or mutating the startup registration.
/// Messages never include registry key paths, raw command values, or executable file paths.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupMutationError {
    /// Underlying operating-system permission failure.
    PermissionDenied,
    /// An existing registration cannot be overwritten or deleted safely under the requested action.
    Conflict(StartupState),
    /// Internal path or command invariant failure.
    InvalidState(&'static str),
    /// Other genuine registry or I/O error.
    IoFailure(io::ErrorKind),
}

impl fmt::Display for StartupMutationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PermissionDenied => {
                write!(
                    f,
                    "Permission denied while accessing Windows startup settings."
                )
            }
            Self::Conflict(StartupState::Stale) => write!(
                f,
                "A stale DeskPilot startup entry already exists and requires explicit repair."
            ),
            Self::Conflict(StartupState::OtherInstall) => write!(
                f,
                "Another DeskPilot installation is currently configured to start with Windows."
            ),
            Self::Conflict(StartupState::Unrecognized) => write!(
                f,
                "An unrecognized startup entry already exists and will not be modified."
            ),
            Self::Conflict(_) => {
                write!(f, "The startup entry state does not permit that operation.")
            }
            Self::InvalidState(msg) => write!(f, "{msg}"),
            Self::IoFailure(_) => write!(f, "Could not access Windows startup settings."),
        }
    }
}

impl std::error::Error for StartupMutationError {}

impl From<io::Error> for StartupMutationError {
    fn from(err: io::Error) -> Self {
        match err.kind() {
            io::ErrorKind::PermissionDenied => Self::PermissionDenied,
            kind => Self::IoFailure(kind),
        }
    }
}

impl From<StartupMutationError> for io::Error {
    fn from(err: StartupMutationError) -> Self {
        let kind = match err {
            StartupMutationError::PermissionDenied => io::ErrorKind::PermissionDenied,
            StartupMutationError::Conflict(_) | StartupMutationError::InvalidState(_) => {
                io::ErrorKind::InvalidInput
            }
            StartupMutationError::IoFailure(kind) => kind,
        };
        io::Error::new(kind, err.to_string())
    }
}

/// Minimal testable registry abstraction covering only the `DeskPilot` startup value.
pub trait StartupRegistry {
    /// Reads the `DeskPilot` value. Must return `Ok(None)` when either the `Run` subkey or
    /// the `DeskPilot` value does not exist.
    fn read_value(&self) -> io::Result<Option<StartupRegistryValue>>;

    /// Writes `command` as `REG_SZ` under the `DeskPilot` value.
    fn write_value(&self, command: &str) -> io::Result<()>;

    /// Deletes only the `DeskPilot` value (never the parent `Run` subkey).
    /// Must return `Ok(())` when the key or value is already absent.
    fn delete_value(&self) -> io::Result<()>;
}

/// Parses a stored startup command expecting `"<absolute_exe_path>" <expected_arg>`.
///
/// Handles quoted paths with spaces, accepts unambiguous spaceless unquoted paths, rejects
/// unclosed/empty quotes, ambiguous unquoted paths with spaces, unexpected or missing arguments,
/// relative paths, UNC paths, and device namespace paths. Never executes or shell-expands strings.
pub fn parse_startup_command(raw: &str, expected_arg: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || expected_arg.trim().is_empty() {
        return None;
    }

    let (exe_part, rest) = if let Some(after_open) = trimmed.strip_prefix('"') {
        let close_idx = after_open.find('"')?;
        let exe_part = &after_open[..close_idx];
        let after_close = &after_open[close_idx + 1..];
        if after_close.contains('"') {
            return None;
        }
        if !after_close.is_empty() && !after_close.chars().next()?.is_whitespace() {
            return None;
        }
        (exe_part, after_close.trim())
    } else {
        if trimmed.contains('"') {
            return None;
        }
        let ws_idx = trimmed.find(char::is_whitespace)?;
        (&trimmed[..ws_idx], trimmed[ws_idx..].trim())
    };

    let mut args = rest.split_whitespace();
    if args.next() != Some(expected_arg) || args.next().is_some() {
        return None;
    }

    validate_local_drive_exe_path(exe_part)
}

fn validate_local_drive_exe_path(raw: &str) -> Option<PathBuf> {
    if raw.is_empty() || raw != raw.trim() || raw.contains('\0') {
        return None;
    }
    ApplicationLauncherService::validate_lexical_path(raw).ok()?;
    let normalized = ApplicationLauncherService::normalize_verbatim_path(PathBuf::from(raw));
    let s = normalized.to_str()?;
    let bytes = s.as_bytes();
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || (bytes[2] != b'\\' && bytes[2] != b'/')
    {
        return None;
    }
    if s.split(['\\', '/']).any(|seg| seg == ".." || seg == ".") {
        return None;
    }
    if !normalized.components().next().is_some_and(|c| {
        matches!(
            c,
            Component::Prefix(_) | Component::RootDir | Component::Normal(_)
        )
    }) {
        return None;
    }
    Some(PathBuf::from(raw))
}

/// Normalizes a local Windows executable path for case-insensitive and separator-insensitive
/// comparison without requiring the path to exist on disk.
pub fn normalize_windows_path(path: &Path) -> Option<String> {
    let stripped = ApplicationLauncherService::normalize_verbatim_path(path.to_path_buf());
    let raw = stripped.to_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    let replaced = raw.replace('/', "\\");
    let mut out = String::with_capacity(replaced.len());
    let mut prev_sep = false;
    for ch in replaced.chars() {
        if ch == '\\' {
            if !prev_sep {
                out.push('\\');
            }
            prev_sep = true;
        } else {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        }
    }
    if out.len() > 3 {
        while out.ends_with('\\') {
            out.pop();
        }
    }
    Some(out)
}

fn file_basename_ascii_lower(path: &Path) -> Option<String> {
    let raw = path.to_str()?.trim();
    let base = raw.rsplit(['\\', '/']).find(|part| !part.is_empty())?;
    Some(base.to_ascii_lowercase())
}

fn paths_match(parsed_exe: &Path, current_exe: &Path, path_exists: &dyn Fn(&Path) -> bool) -> bool {
    if normalize_windows_path(parsed_exe)
        .zip(normalize_windows_path(current_exe))
        .is_some_and(|(a, b)| a == b)
    {
        return true;
    }
    if path_exists(parsed_exe)
        && path_exists(current_exe)
        && let (Ok(canon_parsed), Ok(canon_current)) = (
            std::fs::canonicalize(parsed_exe),
            std::fs::canonicalize(current_exe),
        )
    {
        return normalize_windows_path(&canon_parsed)
            .zip(normalize_windows_path(&canon_current))
            .is_some_and(|(a, b)| a == b);
    }
    false
}

/// Classifies an already-read registry value against `current_exe` and `expected_arg`.
pub fn classify_startup_value(
    raw_value: Option<&StartupRegistryValue>,
    current_exe: &Path,
    expected_arg: &str,
    path_exists: &dyn Fn(&Path) -> bool,
) -> StartupState {
    let Some(value) = raw_value else {
        return StartupState::Disabled;
    };
    let StartupRegistryValue::String(raw_command) = value else {
        return StartupState::Unrecognized;
    };
    let Some(parsed_exe) = parse_startup_command(raw_command, expected_arg) else {
        return StartupState::Unrecognized;
    };
    if paths_match(&parsed_exe, current_exe, path_exists) {
        return StartupState::Enabled;
    }
    let expected_name = file_basename_ascii_lower(current_exe);
    let parsed_name = file_basename_ascii_lower(&parsed_exe);
    if expected_name.is_none() || parsed_name != expected_name {
        return StartupState::Unrecognized;
    }
    if path_exists(&parsed_exe) {
        StartupState::OtherInstall
    } else {
        StartupState::Stale
    }
}

fn validated_current_exe_string(current_exe: &Path) -> Result<PathBuf, StartupMutationError> {
    let raw = current_exe
        .to_str()
        .ok_or(StartupMutationError::InvalidState(
            "Current executable path is not valid UTF-8.",
        ))?;
    validate_local_drive_exe_path(raw).ok_or(StartupMutationError::InvalidState(
        "Current executable path is not a supported local executable.",
    ))?;
    Ok(ApplicationLauncherService::normalize_verbatim_path(
        current_exe.to_path_buf(),
    ))
}

/// Reads and classifies DeskPilot's startup registration from `registry`.
pub fn inspect_startup_state(
    registry: &dyn StartupRegistry,
    current_exe: &Path,
    expected_arg: &str,
    path_exists: &dyn Fn(&Path) -> bool,
) -> Result<StartupState, StartupMutationError> {
    let normalized_current = validated_current_exe_string(current_exe)?;
    let raw = registry.read_value()?;
    Ok(classify_startup_value(
        raw.as_ref(),
        &normalized_current,
        expected_arg,
        path_exists,
    ))
}

/// Enables startup idempotently when absent; refuses to overwrite stale, alternate-install,
/// or unrecognized values.
pub fn enable_startup_guarded(
    registry: &dyn StartupRegistry,
    current_exe: &Path,
    expected_arg: &str,
    path_exists: &dyn Fn(&Path) -> bool,
) -> Result<(), StartupMutationError> {
    let normalized_current = validated_current_exe_string(current_exe)?;
    match inspect_startup_state(registry, &normalized_current, expected_arg, path_exists)? {
        StartupState::Disabled => {
            let cmd = startup_command(&normalized_current, expected_arg);
            registry
                .write_value(&cmd)
                .map_err(StartupMutationError::from)
        }
        StartupState::Enabled => Ok(()),
        other => Err(StartupMutationError::Conflict(other)),
    }
}

/// Disables startup idempotently when absent or owned by `current_exe`; refuses to delete
/// stale, alternate-install, or unrecognized values.
pub fn disable_startup_guarded(
    registry: &dyn StartupRegistry,
    current_exe: &Path,
    expected_arg: &str,
    path_exists: &dyn Fn(&Path) -> bool,
) -> Result<(), StartupMutationError> {
    let normalized_current = validated_current_exe_string(current_exe)?;
    match inspect_startup_state(registry, &normalized_current, expected_arg, path_exists)? {
        StartupState::Enabled => registry.delete_value().map_err(StartupMutationError::from),
        StartupState::Disabled => Ok(()),
        other => Err(StartupMutationError::Conflict(other)),
    }
}

/// Applies an explicit resolution action to a `Stale` or `OtherInstall` DeskPilot entry.
/// Refuses to mutate `Unrecognized` entries.
pub fn resolve_startup_guarded(
    registry: &dyn StartupRegistry,
    current_exe: &Path,
    expected_arg: &str,
    path_exists: &dyn Fn(&Path) -> bool,
    action: StartupResolutionAction,
) -> Result<(), StartupMutationError> {
    let normalized_current = validated_current_exe_string(current_exe)?;
    let state = inspect_startup_state(registry, &normalized_current, expected_arg, path_exists)?;
    match (action, state) {
        (StartupResolutionAction::UpdateStale, StartupState::Stale)
        | (
            StartupResolutionAction::SwitchToCurrent,
            StartupState::OtherInstall | StartupState::Stale,
        ) => {
            let cmd = startup_command(&normalized_current, expected_arg);
            registry
                .write_value(&cmd)
                .map_err(StartupMutationError::from)
        }
        (StartupResolutionAction::ClearStale, StartupState::Stale) => {
            registry.delete_value().map_err(StartupMutationError::from)
        }
        (
            StartupResolutionAction::UpdateStale | StartupResolutionAction::SwitchToCurrent,
            StartupState::Enabled,
        )
        | (StartupResolutionAction::ClearStale, StartupState::Disabled) => Ok(()),
        (_, other) => Err(StartupMutationError::Conflict(other)),
    }
}

/// Thread-safe settings with file persistence. Registered in memory when the app is
/// built and attached to its file in `setup`, like `LaunchHistoryStore`.
#[derive(Debug)]
pub struct SettingsStore {
    path: OnceLock<PathBuf>,
    settings: Mutex<Settings>,
}

impl Default for SettingsStore {
    fn default() -> Self {
        Self::in_memory()
    }
}

impl SettingsStore {
    pub fn in_memory() -> Self {
        Self {
            path: OnceLock::new(),
            settings: Mutex::new(Settings::default()),
        }
    }

    /// Loads settings from `path` (missing or corrupt file = defaults) and keeps the path
    /// for later saves. Can only be attached once.
    pub fn attach_file(&self, path: PathBuf) -> Result<Settings, DomainError> {
        let mut guard = self.lock()?;
        if self.path.get().is_some() {
            return Err(DomainError::InvalidInput(
                "Settings are already attached to a file.".to_string(),
            ));
        }
        let loaded = Self::read_file(&path).unwrap_or_default();
        let _ = self.path.set(path);
        *guard = loaded.clone();
        Ok(loaded)
    }

    fn read_file(path: &Path) -> Option<Settings> {
        let raw = std::fs::read_to_string(path).ok()?;
        let value: Value = serde_json::from_str(&raw).ok()?;
        if value.get("version").and_then(Value::as_u64) != Some(FORMAT_VERSION as u64) {
            return None;
        }
        Some(settings_from_json(&value))
    }

    pub fn get(&self) -> Result<Settings, DomainError> {
        Ok(self.lock()?.clone())
    }

    /// Applies `change` and saves. If saving fails, the in-memory settings are left unchanged.
    pub fn update(&self, change: impl FnOnce(&mut Settings)) -> Result<Settings, DomainError> {
        let mut guard = self.lock()?;
        let mut next = guard.clone();
        change(&mut next);
        self.persist(&next)?;
        *guard = next.clone();
        Ok(next)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Settings>, DomainError> {
        self.settings
            .lock()
            .map_err(|_| DomainError::InternalError("Settings lock poisoned".to_string()))
    }

    fn persist(&self, settings: &Settings) -> Result<(), DomainError> {
        let Some(path) = self.path.get() else {
            return Ok(());
        };
        let json = serde_json::to_string_pretty(&serde_json::json!({
            "version": FORMAT_VERSION,
            "settings": settings,
        }))
        .map_err(|_| DomainError::InternalError("Could not serialize settings.".to_string()))?;
        write_atomic(path, &json)
            .map_err(|_| DomainError::OperationFailed("Could not save settings.".to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "deskpilot-settings-test-{}-{}",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join(SETTINGS_FILE_NAME)
    }

    #[test]
    fn normalizes_valid_shortcuts() {
        assert_eq!(
            normalize_shortcut("ctrl+alt+space").unwrap(),
            "Ctrl+Alt+Space"
        );
        assert_eq!(
            normalize_shortcut(" Alt + Ctrl + k ").unwrap(),
            "Ctrl+Alt+K"
        );
        assert_eq!(
            normalize_shortcut("win+shift+F13").unwrap(),
            "Shift+Super+F13"
        );
        assert_eq!(normalize_shortcut("Control+7").unwrap(), "Ctrl+7");
        assert_eq!(normalize_shortcut("super+space").unwrap(), "Super+Space");
    }

    #[test]
    fn rejects_unsafe_or_malformed_shortcuts() {
        for bad in [
            "",
            "space",
            "a",
            "shift+a",
            "ctrl+",
            "ctrl++a",
            "ctrl+ctrl+a",
            "ctrl+a+b",
            "ctrl+alt",
            "ctrl+F25",
            "ctrl+F01",
            "ctrl+enter",
            "ctrl+é",
        ] {
            assert!(normalize_shortcut(bad).is_err(), "should reject {bad:?}");
        }
    }

    #[test]
    fn label_shows_win_for_super() {
        assert_eq!(shortcut_label("Ctrl+Super+K"), "Ctrl+Win+K");
        assert_eq!(shortcut_label("Ctrl+Alt+Space"), "Ctrl+Alt+Space");
    }

    #[test]
    fn startup_command_quotes_the_path() {
        let exe = Path::new(r"C:\Program Files\DeskPilot\deskpilot.exe");
        assert_eq!(
            startup_command(exe, "--autostart"),
            r#""C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#
        );
    }

    #[test]
    fn glass_is_on_by_default_and_ignores_the_old_default() {
        let read = |v: Value| settings_from_json(&json!({ "settings": v })).glass_effect;
        assert!(Settings::default().glass_effect);
        assert!(read(json!({ "glassEffect": false })));
        assert!(!read(json!({ "glassLook": false })));
        let off = Settings {
            glass_effect: false,
            ..Settings::default()
        };
        assert!(!read(serde_json::to_value(&off).unwrap()));
    }

    #[test]
    fn reads_fields_independently_and_falls_back_per_field() {
        let s = settings_from_json(&json!({
            "version": 1,
            "settings": {
                "theme": "purple",
                "historyEnabled": false,
                "launcherShortcut": "shift+a",
                "glassLook": false,
                "unknownFutureField": 42
            }
        }));
        assert_eq!(s.theme, ThemePreference::System);
        assert!(!s.history_enabled);
        assert_eq!(s.launcher_shortcut, DEFAULT_SHORTCUT);
        assert!(!s.glass_effect);
    }

    #[test]
    fn what_came_with_v0_14_is_on_and_can_be_switched_off() {
        let read = |value: Value| {
            let s = settings_from_json(&json!({ "version": 1, "settings": value }));
            [
                s.opening_animation,
                s.screen_time,
                s.update_alerts,
                s.app_update_alerts,
            ]
        };
        assert_eq!(read(json!({})), [true; 4]);
        let off = Settings {
            opening_animation: false,
            screen_time: false,
            update_alerts: false,
            app_update_alerts: false,
            ..Settings::default()
        };
        assert_eq!(read(serde_json::to_value(&off).unwrap()), [false; 4]);
    }

    #[test]
    fn nothing_is_closed_until_the_user_turns_it_on() {
        let read = |value: Value| settings_from_json(&json!({ "version": 1, "settings": value }));
        let fresh = read(json!({}));
        assert!(!fresh.auto_close);
        assert_eq!(
            (fresh.auto_close_hours, fresh.storage_alert_percent),
            (4, 10)
        );
        assert!(fresh.storage_alerts && fresh.battery_use && fresh.battery_alerts);
        assert!(fresh.check_downloads && fresh.kept_open.is_empty());

        let app = format!("app_{}", "a".repeat(32));
        let chosen = Settings {
            storage_alerts: false,
            storage_alert_percent: 5,
            battery_use: false,
            battery_alerts: false,
            check_downloads: false,
            auto_close: true,
            auto_close_hours: 8,
            kept_open: vec![app.clone()],
            tour_done: true,
            ..Settings::default()
        };
        assert_eq!(read(serde_json::to_value(&chosen).unwrap()), chosen);

        let damaged = read(json!({
            "autoClose": "yes", "autoCloseHours": 0, "storageAlertPercent": 300,
            "keptOpen": ["C:\\x.exe", 5, app]
        }));
        assert!(!damaged.auto_close);
        assert_eq!(
            (damaged.auto_close_hours, damaged.storage_alert_percent),
            (4, 10)
        );
        assert_eq!(damaged.kept_open.len(), 1);
    }

    #[test]
    fn store_apps_is_on_by_default_and_read_from_json() {
        assert!(Settings::default().store_apps);
        // Written by v0.2-v0.4 for everyone, so it is not a choice to keep off.
        let old_default = settings_from_json(&json!({ "settings": { "storeApps": false } }));
        assert!(old_default.store_apps);
        let invalid = settings_from_json(&json!({ "settings": { "microsoftStoreApps": "no" } }));
        assert!(invalid.store_apps);
        let off = settings_from_json(&json!({ "settings": { "microsoftStoreApps": false } }));
        assert!(!off.store_apps);
        let saved = serde_json::to_value(&off).unwrap();
        assert!(!settings_from_json(&json!({ "settings": saved })).store_apps);
    }

    #[test]
    fn update_checks_are_on_until_switched_off() {
        let read = |v: Value| settings_from_json(&json!({ "settings": v })).check_updates;
        assert!(Settings::default().check_updates);
        assert!(read(json!({ "checkUpdates": "no" })));
        let off = Settings {
            check_updates: false,
            ..Settings::default()
        };
        assert!(!read(serde_json::to_value(&off).unwrap()));
    }

    #[test]
    fn launcher_tools_have_safe_defaults_and_are_read_from_json() {
        let read = |v: Value| settings_from_json(&json!({ "settings": v }));
        let defaults = read(json!({}));
        assert!(!defaults.clipboard_history, "off until the user says yes");
        assert!(defaults.pc_commands && defaults.web_search);
        assert_eq!(defaults.search_engine, SearchEngine::Google);

        let changed = Settings {
            clipboard_history: true,
            clipboard_ignored: vec![IgnoredProgram {
                program: "keepass.exe".into(),
                name: "KeePass".into(),
            }],
            pc_commands: false,
            web_search: false,
            search_engine: SearchEngine::DuckDuckGo,
            ..Settings::default()
        };
        assert_eq!(read(serde_json::to_value(&changed).unwrap()), changed);

        let odd = read(json!({
            "clipboardHistory": "yes",
            "searchEngine": "altavista",
            "clipboardIgnored": [
                { "program": "C:\\a.exe", "name": "a" },
                { "program": "A.EXE", "name": "a" },
                { "program": "ok.exe", "name": "ok" },
                7
            ],
        }));
        assert!(!odd.clipboard_history);
        assert_eq!(odd.search_engine, SearchEngine::Google);
        assert_eq!(odd.clipboard_ignored.len(), 1);
    }

    #[test]
    fn program_names_are_plain_file_names() {
        assert_eq!(
            normalize_program_name("KeePassXC.exe").as_deref(),
            Some("keepassxc.exe")
        );
        for bad in [
            "",
            ".exe",
            "notepad",
            r"C:\a.exe",
            "a/b.exe",
            "a\n.exe",
            "*.exe",
        ] {
            assert_eq!(normalize_program_name(bad), None, "{bad}");
        }
    }

    #[test]
    fn language_follows_windows_unless_a_known_one_is_saved() {
        let read =
            |v: Value| settings_from_json(&json!({ "settings": { "language": v } })).language;
        assert_eq!(Settings::default().language, LanguagePreference::System);
        assert_eq!(read(json!("fr")), LanguagePreference::Fr);
        assert_eq!(read(json!("en")), LanguagePreference::En);
        assert_eq!(read(json!("xx")), LanguagePreference::System);
    }

    #[test]
    fn update_persists_and_reloads() {
        let path = temp_path("roundtrip");
        let store = SettingsStore::in_memory();
        assert_eq!(
            store.attach_file(path.clone()).unwrap(),
            Settings::default()
        );

        store
            .update(|s| {
                s.theme = ThemePreference::Dark;
                s.launcher_shortcut = "Ctrl+Super+K".to_string();
            })
            .unwrap();

        let reloaded = SettingsStore::in_memory();
        let s = reloaded.attach_file(path.clone()).unwrap();
        assert_eq!(s.theme, ThemePreference::Dark);
        assert_eq!(s.launcher_shortcut, "Ctrl+Super+K");
        assert!(reloaded.attach_file(path.clone()).is_err());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn corrupt_or_unknown_version_files_give_defaults() {
        let path = temp_path("corrupt");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{ not json").unwrap();
        assert_eq!(
            SettingsStore::in_memory()
                .attach_file(path.clone())
                .unwrap(),
            Settings::default()
        );
        std::fs::write(&path, r#"{"version": 2, "settings": {"theme": "dark"}}"#).unwrap();
        assert_eq!(
            SettingsStore::in_memory()
                .attach_file(path.clone())
                .unwrap(),
            Settings::default()
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn in_memory_store_updates_without_a_file() {
        let store = SettingsStore::in_memory();
        let s = store.update(|s| s.history_enabled = false).unwrap();
        assert!(!s.history_enabled);
        assert!(!store.get().unwrap().history_enabled);
    }

    #[derive(Debug, Default)]
    struct FakeRegistryState {
        subkey_exists: bool,
        value: Option<StartupRegistryValue>,
        read_error: Option<io::ErrorKind>,
        write_error: Option<io::ErrorKind>,
        delete_error: Option<io::ErrorKind>,
        writes: usize,
        deletes: usize,
    }

    #[derive(Debug, Default)]
    struct FakeStartupRegistry {
        inner: Mutex<FakeRegistryState>,
    }

    impl FakeStartupRegistry {
        fn with_missing_key() -> Self {
            Self::default()
        }

        fn with_empty_key() -> Self {
            Self {
                inner: Mutex::new(FakeRegistryState {
                    subkey_exists: true,
                    ..Default::default()
                }),
            }
        }

        fn with_str_value(val: &str) -> Self {
            Self {
                inner: Mutex::new(FakeRegistryState {
                    subkey_exists: true,
                    value: Some(StartupRegistryValue::String(val.to_string())),
                    ..Default::default()
                }),
            }
        }

        fn with_unsupported_type() -> Self {
            Self {
                inner: Mutex::new(FakeRegistryState {
                    subkey_exists: true,
                    value: Some(StartupRegistryValue::UnsupportedType),
                    ..Default::default()
                }),
            }
        }

        fn set_read_error(&self, kind: io::ErrorKind) {
            self.inner.lock().unwrap().read_error = Some(kind);
        }

        fn set_write_error(&self, kind: io::ErrorKind) {
            self.inner.lock().unwrap().write_error = Some(kind);
        }

        fn set_delete_error(&self, kind: io::ErrorKind) {
            self.inner.lock().unwrap().delete_error = Some(kind);
        }

        fn snapshot(&self) -> (bool, Option<StartupRegistryValue>, usize, usize) {
            let g = self.inner.lock().unwrap();
            (g.subkey_exists, g.value.clone(), g.writes, g.deletes)
        }
    }

    impl StartupRegistry for FakeStartupRegistry {
        fn read_value(&self) -> io::Result<Option<StartupRegistryValue>> {
            let g = self.inner.lock().unwrap();
            if let Some(kind) = g.read_error {
                return Err(io::Error::new(kind, "fake read error"));
            }
            if !g.subkey_exists {
                return Ok(None);
            }
            Ok(g.value.clone())
        }

        fn write_value(&self, command: &str) -> io::Result<()> {
            let mut g = self.inner.lock().unwrap();
            if let Some(kind) = g.write_error {
                return Err(io::Error::new(kind, "fake write error"));
            }
            g.subkey_exists = true;
            g.value = Some(StartupRegistryValue::String(command.to_string()));
            g.writes += 1;
            Ok(())
        }

        fn delete_value(&self) -> io::Result<()> {
            let mut g = self.inner.lock().unwrap();
            if let Some(kind) = g.delete_error {
                return Err(io::Error::new(kind, "fake delete error"));
            }
            if !g.subkey_exists {
                return Ok(());
            }
            g.value = None;
            g.deletes += 1;
            Ok(())
        }
    }

    fn current_exe() -> &'static Path {
        Path::new(r"C:\Program Files\DeskPilot\deskpilot.exe")
    }

    #[test]
    fn missing_run_key_and_empty_key_and_missing_value_report_disabled() {
        let missing_key = FakeStartupRegistry::with_missing_key();
        assert_eq!(
            inspect_startup_state(&missing_key, current_exe(), "--autostart", &|_| false).unwrap(),
            StartupState::Disabled
        );

        let empty_key = FakeStartupRegistry::with_empty_key();
        assert_eq!(
            inspect_startup_state(&empty_key, current_exe(), "--autostart", &|_| false).unwrap(),
            StartupState::Disabled
        );

        assert_eq!(
            classify_startup_value(None, current_exe(), "--autostart", &|_| false),
            StartupState::Disabled
        );
    }

    #[test]
    fn recognizes_valid_current_executable_with_case_and_separator_differences() {
        for cmd in [
            r#""C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#,
            r#""c:\program files\deskpilot\deskpilot.exe" --autostart"#,
            r#""C:/Program Files/DeskPilot/deskpilot.exe" --autostart"#,
            r#""\\?\C:\PROGRAM FILES\DeskPilot\\deskpilot.exe" --autostart"#,
        ] {
            let reg = FakeStartupRegistry::with_str_value(cmd);
            assert_eq!(
                inspect_startup_state(&reg, current_exe(), "--autostart", &|_| false).unwrap(),
                StartupState::Enabled,
                "expected Enabled for {cmd}"
            );
        }
    }

    #[test]
    fn classifies_stale_and_alternate_installs_distinctly() {
        let stale_reg = FakeStartupRegistry::with_str_value(
            r#""C:\Legacy Dir\DeskPilot\deskpilot.exe" --autostart"#,
        );
        assert_eq!(
            inspect_startup_state(&stale_reg, current_exe(), "--autostart", &|_| false).unwrap(),
            StartupState::Stale
        );

        let alt_reg = FakeStartupRegistry::with_str_value(
            r#""D:\Portable\DeskPilot\deskpilot.exe" --autostart"#,
        );
        assert_eq!(
            inspect_startup_state(&alt_reg, current_exe(), "--autostart", &|p| {
                p == Path::new(r"D:\Portable\DeskPilot\deskpilot.exe")
            })
            .unwrap(),
            StartupState::OtherInstall
        );
    }

    #[test]
    fn rejects_foreign_malformed_ambiguous_extra_args_unc_device_and_non_string() {
        let cases = [
            // Foreign executables
            r#""C:\Tools\other.exe" --autostart"#,
            r#""C:\Windows\System32\notepad.exe" --autostart"#,
            // Malformed quoted commands
            r#""C:\Program Files\DeskPilot\deskpilot.exe --autostart"#,
            r#""" --autostart"#,
            r#""   " --autostart"#,
            r#""C:\Program Files\DeskPilot\deskpilot.exe"--autostart"#,
            r#"" C:\Program Files\DeskPilot\deskpilot.exe " --autostart"#,
            r#""C:\DeskPilot\deskpilot.exe" "extra" --autostart"#,
            "",
            "   ",
            // Ambiguous unquoted paths with spaces
            r#"C:\Program Files\DeskPilot\deskpilot.exe --autostart"#,
            // Missing or unexpected arguments
            r#""C:\Program Files\DeskPilot\deskpilot.exe""#,
            r#""C:\Program Files\DeskPilot\deskpilot.exe" --autostart --debug"#,
            r#""C:\Program Files\DeskPilot\deskpilot.exe" --minimized"#,
            r#"cmd.exe /c "C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#,
            // Relative or traversal paths
            r#""deskpilot.exe" --autostart"#,
            r#""C:\Program Files\DeskPilot\..\Other\deskpilot.exe" --autostart"#,
            // UNC paths
            r#""\\server\share\deskpilot.exe" --autostart"#,
            r#""//server/share/deskpilot.exe" --autostart"#,
            r#""\\?\UNC\server\share\deskpilot.exe" --autostart"#,
            // Device namespace paths
            r#""\\.\C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#,
            r#""\\?\GlobalRoot\Device\HarddiskVolume1\deskpilot.exe" --autostart"#,
            r#""\\?\Volume{12345678-1234-1234-1234-123456789012}\deskpilot.exe" --autostart"#,
            r#""\\?\PIPE\deskpilot.exe" --autostart"#,
        ];

        for raw in cases {
            let reg = FakeStartupRegistry::with_str_value(raw);
            assert_eq!(
                inspect_startup_state(&reg, current_exe(), "--autostart", &|_| true).unwrap(),
                StartupState::Unrecognized,
                "expected Unrecognized for {raw:?}"
            );
        }

        let non_str = FakeStartupRegistry::with_unsupported_type();
        assert_eq!(
            inspect_startup_state(&non_str, current_exe(), "--autostart", &|_| true).unwrap(),
            StartupState::Unrecognized
        );
    }

    #[test]
    fn permission_denied_is_preserved_without_leaking_paths() {
        let read_denied = FakeStartupRegistry::with_empty_key();
        read_denied.set_read_error(io::ErrorKind::PermissionDenied);
        let err = inspect_startup_state(&read_denied, current_exe(), "--autostart", &|_| false)
            .unwrap_err();
        assert_eq!(err, StartupMutationError::PermissionDenied);
        assert!(!err.to_string().contains("CurrentVersion"));
        assert!(!err.to_string().contains("Program Files"));
        assert_eq!(io::Error::from(err).kind(), io::ErrorKind::PermissionDenied);

        let write_denied = FakeStartupRegistry::with_empty_key();
        write_denied.set_write_error(io::ErrorKind::PermissionDenied);
        let err = enable_startup_guarded(&write_denied, current_exe(), "--autostart", &|_| false)
            .unwrap_err();
        assert_eq!(err, StartupMutationError::PermissionDenied);

        let delete_denied = FakeStartupRegistry::with_str_value(
            r#""C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#,
        );
        delete_denied.set_delete_error(io::ErrorKind::PermissionDenied);
        let err = disable_startup_guarded(&delete_denied, current_exe(), "--autostart", &|_| false)
            .unwrap_err();
        assert_eq!(err, StartupMutationError::PermissionDenied);
    }

    #[test]
    fn enable_and_disable_are_idempotent() {
        let reg = FakeStartupRegistry::with_missing_key();
        enable_startup_guarded(&reg, current_exe(), "--autostart", &|_| false).unwrap();
        let (subkey_exists, value, writes, deletes) = reg.snapshot();
        assert!(subkey_exists);
        assert_eq!(
            value,
            Some(StartupRegistryValue::String(
                r#""C:\Program Files\DeskPilot\deskpilot.exe" --autostart"#.to_string()
            ))
        );
        assert_eq!((writes, deletes), (1, 0));

        // Second enable is a no-op.
        enable_startup_guarded(&reg, current_exe(), "--autostart", &|_| false).unwrap();
        assert_eq!(reg.snapshot().2, 1);

        // Disable removes the value cleanly; second disable is a no-op.
        disable_startup_guarded(&reg, current_exe(), "--autostart", &|_| false).unwrap();
        let (subkey_exists, value, writes, deletes) = reg.snapshot();
        assert!(subkey_exists);
        assert_eq!(value, None);
        assert_eq!((writes, deletes), (1, 1));

        disable_startup_guarded(&reg, current_exe(), "--autostart", &|_| false).unwrap();
        assert_eq!(reg.snapshot().3, 1);
    }

    #[test]
    fn refuses_to_overwrite_or_delete_stale_other_install_or_foreign_entries() {
        let protected_cases = [
            (
                r#""C:\MissingOld\deskpilot.exe" --autostart"#,
                false,
                StartupState::Stale,
            ),
            (
                r#""D:\ExistingOther\deskpilot.exe" --autostart"#,
                true,
                StartupState::OtherInstall,
            ),
            (
                r#""C:\ThirdParty\other.exe" --autostart"#,
                true,
                StartupState::Unrecognized,
            ),
        ];

        for (raw, exists_flag, expected_state) in protected_cases {
            let reg = FakeStartupRegistry::with_str_value(raw);
            let exists = |_: &Path| exists_flag;

            let enable_err =
                enable_startup_guarded(&reg, current_exe(), "--autostart", &exists).unwrap_err();
            assert_eq!(enable_err, StartupMutationError::Conflict(expected_state));

            let disable_err =
                disable_startup_guarded(&reg, current_exe(), "--autostart", &exists).unwrap_err();
            assert_eq!(disable_err, StartupMutationError::Conflict(expected_state));

            let (_, value, writes, deletes) = reg.snapshot();
            assert_eq!(value, Some(StartupRegistryValue::String(raw.to_string())));
            assert_eq!((writes, deletes), (0, 0));
        }

        let non_str = FakeStartupRegistry::with_unsupported_type();
        assert_eq!(
            enable_startup_guarded(&non_str, current_exe(), "--autostart", &|_| false).unwrap_err(),
            StartupMutationError::Conflict(StartupState::Unrecognized)
        );
        assert_eq!(
            disable_startup_guarded(&non_str, current_exe(), "--autostart", &|_| false)
                .unwrap_err(),
            StartupMutationError::Conflict(StartupState::Unrecognized)
        );
        assert_eq!(
            non_str.snapshot().1,
            Some(StartupRegistryValue::UnsupportedType)
        );
    }

    #[test]
    fn resolve_actions_support_stale_and_other_install_and_refuse_unrecognized() {
        // 1. UpdateStale replaces missing-target DeskPilot entry.
        let stale =
            FakeStartupRegistry::with_str_value(r#""C:\MissingOld\deskpilot.exe" --autostart"#);
        resolve_startup_guarded(
            &stale,
            current_exe(),
            "--autostart",
            &|_| false,
            StartupResolutionAction::UpdateStale,
        )
        .unwrap();
        assert_eq!(
            inspect_startup_state(&stale, current_exe(), "--autostart", &|_| false).unwrap(),
            StartupState::Enabled
        );

        // 2. ClearStale deletes missing-target DeskPilot entry, refuses OtherInstall.
        let stale2 =
            FakeStartupRegistry::with_str_value(r#""C:\MissingOld\deskpilot.exe" --autostart"#);
        resolve_startup_guarded(
            &stale2,
            current_exe(),
            "--autostart",
            &|_| false,
            StartupResolutionAction::ClearStale,
        )
        .unwrap();
        assert_eq!(stale2.snapshot().1, None);

        let other =
            FakeStartupRegistry::with_str_value(r#""D:\ExistingOther\deskpilot.exe" --autostart"#);
        assert_eq!(
            resolve_startup_guarded(
                &other,
                current_exe(),
                "--autostart",
                &|_| true,
                StartupResolutionAction::UpdateStale,
            )
            .unwrap_err(),
            StartupMutationError::Conflict(StartupState::OtherInstall)
        );
        resolve_startup_guarded(
            &other,
            current_exe(),
            "--autostart",
            &|_| true,
            StartupResolutionAction::SwitchToCurrent,
        )
        .unwrap();
        assert_eq!(
            inspect_startup_state(&other, current_exe(), "--autostart", &|_| true).unwrap(),
            StartupState::Enabled
        );

        // 3. All resolve actions strictly refuse Unrecognized entries.
        let foreign = FakeStartupRegistry::with_str_value(r#""C:\Other\app.exe" --autostart"#);
        for action in [
            StartupResolutionAction::UpdateStale,
            StartupResolutionAction::ClearStale,
            StartupResolutionAction::SwitchToCurrent,
        ] {
            assert_eq!(
                resolve_startup_guarded(&foreign, current_exe(), "--autostart", &|_| true, action)
                    .unwrap_err(),
                StartupMutationError::Conflict(StartupState::Unrecognized)
            );
        }
    }
}
