pub mod app_windows;
pub mod app_work;
pub mod application_discovery;
pub mod autostart;
pub mod clipboard;
mod com;
pub mod defender;
pub mod elevation;
pub mod file_preview;
pub mod front_app;
pub mod icon_extractor;
pub mod installed_apps;
pub mod local_time;
pub mod music;
pub mod notifications;
pub mod os_version;
pub mod packaged_apps;
pub mod pictures;
pub mod power;
pub mod process_provider;
pub mod quick_tools;
pub mod screen;
pub mod shell_open;
pub mod system_provider;
pub mod updater;
pub mod window_layout;
pub mod winget;

pub use app_windows::{OpenWindow, bring_to_front, list_open_windows, switch_to_window};
pub use app_work::{
    ask_to_close, battery_charge, is_full_screen, process_work, processes_with_sound,
};
pub use application_discovery::{RawDiscoveredEntry, WindowsApplicationScanner};
pub use autostart::{
    WindowsRunKeyStore, disable_start_with_windows, enable_start_with_windows,
    inspect_start_with_windows_state, is_start_with_windows_enabled,
};
pub use clipboard::{
    ClipboardWatcher, CopiedItem, foreground_window, paste_into, read_clipboard_text,
    write_clipboard, write_file, write_picture, write_private_text,
};
pub use defender::{ScanAnswer, is_live_protection_on, quarantine, removable_drives, scan};
pub use elevation::is_process_elevated;
pub use file_preview::{is_online_only, pdf_first_page, pdf_pages, thumbnail};
pub use front_app::{FrontApp, app_in_front, app_of_process, is_user_away};
pub use icon_extractor::extract_icon_rgba;
pub use installed_apps::{
    OpenUninstaller, folder_size, is_in_windows_folder, package_folder, read_installed_entries,
    start_uninstaller,
};
pub use local_time::{add_local_days, local_day};
pub use music::{Music, MusicAction, control_music, current_music, music_picture};
#[cfg(debug_assertions)]
pub use notifications::test_log;
pub use notifications::{Notification, can_notify_now, hide_notification, show_notification};
pub use os_version::windows_is_french;
pub use packaged_apps::{
    activate_packaged_app, enumerate_packaged_apps, extract_packaged_icon_rgba,
};
pub use pictures::{decode_picture, encode_picture, pick_picture_place, read_picture};
pub use power::{move_to_recycle_bin, recycle_bin_size, run_pc_command};
pub use process_provider::{
    RawProcessCandidate, WindowsProcessProvider, filetime_ticks_to_iso8601,
};
pub use quick_tools::{
    Battery, battery, brightness, network_address, play_notification_sound, set_brightness,
    set_volume, volume,
};
pub use screen::{capture_screen, read_text};
pub use shell_open::{
    is_safe_to_open, open_path, open_settings_page, open_web_page, personal_folders, pick_files,
    pick_folder, run_as_administrator, show_in_folder,
};
pub use system_provider::WindowsSystemProvider;
pub use updater::{
    clear_downloads, download_installer, fetch_small, is_installed_copy, post_json,
    start_installer,
};
pub use window_layout::{is_on_top, move_window, set_on_top};
pub use winget::{winget_install, winget_list};
