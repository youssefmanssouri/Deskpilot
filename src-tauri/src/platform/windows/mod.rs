pub mod app_windows;
pub mod application_discovery;
pub mod autostart;
pub mod clipboard;
mod com;
pub mod elevation;
pub mod icon_extractor;
pub mod os_version;
pub mod packaged_apps;
pub mod power;
pub mod process_provider;
pub mod shell_open;
pub mod system_provider;
pub mod updater;

pub use app_windows::{OpenWindow, list_open_windows, switch_to_window};
pub use application_discovery::{RawDiscoveredEntry, WindowsApplicationScanner};
pub use autostart::{
    WindowsRunKeyStore, disable_start_with_windows, enable_start_with_windows,
    inspect_start_with_windows_state, is_start_with_windows_enabled,
};
pub use clipboard::{ClipboardWatcher, CopiedItem, foreground_window, paste_into, write_clipboard};
pub use elevation::is_process_elevated;
pub use icon_extractor::extract_icon_rgba;
pub use os_version::windows_is_french;
pub use packaged_apps::{
    activate_packaged_app, enumerate_packaged_apps, extract_packaged_icon_rgba,
};
pub use power::run_pc_command;
pub use process_provider::{
    RawProcessCandidate, WindowsProcessProvider, filetime_ticks_to_iso8601,
};
pub use shell_open::{
    is_safe_to_open, open_path, open_settings_page, open_web_page, personal_folders,
    run_as_administrator, show_in_folder,
};
pub use system_provider::WindowsSystemProvider;
pub use updater::{
    clear_downloads, download_installer, fetch_small, is_installed_copy, start_installer,
};
