pub mod commands;
pub mod core;
pub mod error;
pub mod models;
pub mod platform;
pub mod security;
pub mod state;
pub mod tray;

use crate::commands::app_care::AutoCloseState;
use crate::commands::launcher::activate_launcher_shortcut;
use crate::core::app_preferences::{APP_PREFERENCES_FILE_NAME, AppPreferencesStore};
use crate::core::app_updates::{UPDATE_NOTICES_FILE_NAME, UpdateNotices};
use crate::core::battery_use::{BATTERY_USE_FILE_NAME, BatteryStore};
use crate::core::launcher::{LAUNCHER_WINDOW_LABEL, LauncherShortcutState};
use crate::core::reminders::{REMINDERS_FILE_NAME, ReminderDays};
use crate::core::screen_time::{SCREEN_TIME_FILE_NAME, ScreenTimeStore};
use crate::core::security_check::{SECURITY_FILE_NAME, SecurityStore};
use crate::core::settings::{SETTINGS_FILE_NAME, Settings, SettingsStore};
use crate::core::{
    ClipboardStore, FileSearchStore, HISTORY_FILE_NAME, LAUNCHER_ITEMS_FILE_NAME,
    LaunchHistoryStore, LauncherItemsStore, TimerStore,
};
use state::AppState;
use std::ffi::OsString;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// Argument the "Start with Windows" entry passes, so DeskPilot can start in the tray at login.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Argument the MSI passes on a full uninstall (see `wix/main.wxs`): DeskPilot removes its own
/// "Start with Windows" entry and exits without starting the app.
pub const REMOVE_STARTUP_ENTRY_ARG: &str = "--remove-startup-entry";

/// True only when the arguments after the program name are exactly
/// [`REMOVE_STARTUP_ENTRY_ARG`]. Any other combination starts the app normally.
pub fn is_remove_startup_entry_request(args: impl IntoIterator<Item = OsString>) -> bool {
    let mut args = args.into_iter();
    matches!((args.next(), args.next()), (Some(arg), None) if arg == REMOVE_STARTUP_ENTRY_ARG)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = AppState::new("DeskPilot", env!("CARGO_PKG_VERSION"));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(app_state)
        .manage(LauncherShortcutState::new())
        // State that commands use is registered up front so a command can never hit
        // unmanaged state; files are attached in `setup` once the app-data folder is known.
        .manage(LaunchHistoryStore::in_memory())
        .manage(AppPreferencesStore::in_memory())
        .manage(SettingsStore::in_memory())
        .manage(FileSearchStore::new())
        .manage(ClipboardStore::new())
        .manage(LauncherItemsStore::in_memory())
        .manage(crate::core::bookmarks::BookmarkStore::default())
        .manage(commands::screen_tools::ScreenCopy::default())
        .manage(commands::batch_files::BatchStore::default())
        .manage(commands::app_installs::InstallStore::default())
        .manage(core::winget::WingetStore::default())
        .manage(crate::core::app_updates::AppUpdatesStore::default())
        .manage(UpdateNotices::default())
        .manage(ScreenTimeStore::in_memory())
        .manage(BatteryStore::in_memory())
        .manage(ReminderDays::default())
        .manage(SecurityStore::default())
        .manage(AutoCloseState::default())
        .manage(commands::app_details::AppDetailsStore::default())
        .manage(TimerStore::default())
        .manage(commands::timers::TimerClock::default())
        .manage(commands::clipboard::ClipboardWatch::default())
        .manage(commands::launcher::PreviousWindow::default())
        .manage(crate::core::updates::UpdateState::default())
        .manage(crate::core::AppIconCache::new())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<AppState>();
                if window.label() == LAUNCHER_WINDOW_LABEL {
                    // The launcher is reused for every shortcut press: hide it instead of
                    // destroying it, except while the app is quitting.
                    if !state.is_quitting() {
                        let _ = window.hide();
                        api.prevent_close();
                    }
                } else if window.label() == commands::timers::FOCUS_WINDOW_LABEL {
                    commands::timers::stop_focus(window.app_handle());
                } else if window.label() == commands::timers::TIMER_WINDOW_LABEL {
                    commands::timers::dismiss_rung(window.app_handle());
                } else if window.label() == commands::screen_tools::SCREEN_WINDOW_LABEL
                    || window.label() == commands::app_installs::INSTALL_WINDOW_LABEL
                {
                    // Closes; the picture of the screen is dropped below.
                } else {
                    tray::handle_close_requested(&state, window, api);
                }
            }
            tauri::WindowEvent::Destroyed if window.label() == tray::MAIN_WINDOW_LABEL => {
                // Without this, the hidden launcher window would keep the process alive
                // after the main window closes when no tray icon is available.
                let state = window.state::<AppState>();
                if !state.is_quitting() {
                    state.set_quitting(true);
                    window.app_handle().exit(0);
                }
            }
            tauri::WindowEvent::Destroyed
                if window.label() == commands::screen_tools::SCREEN_WINDOW_LABEL =>
            {
                window
                    .state::<commands::screen_tools::ScreenCopy>()
                    .set(Vec::new());
            }
            _ => {}
        })
        .setup(|app| {
            // 1. Settings and history. Without an app-data folder both stay in memory.
            let data_dir = app.path().app_data_dir().ok();
            let settings = match &data_dir {
                Some(dir) => app
                    .state::<SettingsStore>()
                    .attach_file(dir.join(SETTINGS_FILE_NAME))
                    .unwrap_or_default(),
                None => Settings::default(),
            };
            let history = app.state::<LaunchHistoryStore>();
            if let Some(dir) = &data_dir {
                let _ = history.attach_file(dir.join(HISTORY_FILE_NAME));
                let _ = app
                    .state::<AppPreferencesStore>()
                    .attach_file(dir.join(APP_PREFERENCES_FILE_NAME));
            }
            app.state::<ScreenTimeStore>()
                .set_enabled(settings.screen_time);
            app.state::<BatteryStore>()
                .0
                .set_enabled(settings.battery_use);
            // Local, so texts, notes and screen time are never copied to another PC with the user profile.
            if let Ok(dir) = app.path().app_local_data_dir() {
                let _ = app
                    .state::<LauncherItemsStore>()
                    .attach_file(dir.join(LAUNCHER_ITEMS_FILE_NAME));
                app.state::<ScreenTimeStore>()
                    .attach_file(dir.join(SCREEN_TIME_FILE_NAME));
                app.state::<UpdateNotices>()
                    .attach_file(dir.join(UPDATE_NOTICES_FILE_NAME));
                app.state::<BatteryStore>()
                    .0
                    .attach_file(dir.join(BATTERY_USE_FILE_NAME));
                app.state::<ReminderDays>()
                    .attach_file(dir.join(REMINDERS_FILE_NAME));
                app.state::<SecurityStore>()
                    .attach_file(dir.join(SECURITY_FILE_NAME));
            }
            history.set_enabled(settings.history_enabled);
            app.state::<FileSearchStore>()
                .set_enabled(settings.file_search);
            // Clipboard history, if the user turned it on. A failure only leaves it empty.
            app.state::<ClipboardStore>().attach_folder(
                commands::clipboard::clipboard_folder(app.handle()),
                settings.clipboard_history,
            );
            if let Err(err) =
                commands::clipboard::watch_clipboard(app.handle(), settings.clipboard_history)
            {
                eprintln!("[DeskPilot] Clipboard history is not running: {err}");
            }
            commands::updates::remove_old_downloads(app.handle());

            // 2. Main window. Built here, after the settings are loaded.
            WebviewWindowBuilder::new(
                app,
                tray::MAIN_WINDOW_LABEL,
                WebviewUrl::App("index.html".into()),
            )
            .title("DeskPilot")
            .inner_size(960.0, 680.0)
            .min_inner_size(520.0, 450.0)
            .build()?;

            // 3. Launcher shortcut from settings. A conflict is reported in the UI
            //    instead of failing startup.
            activate_launcher_shortcut(app.handle(), &settings.launcher_shortcut);

            // 4. Tray, then start hidden if Windows launched DeskPilot at login. Only hide
            //    when the tray exists, so the app is never left without a visible window.
            tray::init_tray_lifecycle(app, settings.language)?;
            commands::timers::watch_reminders(app.handle().clone());
            commands::screen_time::watch_screen_time(app.handle().clone());
            commands::app_alerts::watch_app_updates(app.handle().clone());
            commands::app_care::watch_apps(app.handle().clone());
            commands::security::watch_downloads(app.handle().clone());
            let started_at_login = std::env::args().any(|a| a == AUTOSTART_ARG);
            if started_at_login && app.state::<AppState>().is_tray_available() {
                let _ = tray::hide_main_window(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::status::get_app_status,
            commands::status::validate_command_intent,
            commands::status::is_running_elevated,
            commands::applications::discover_applications,
            commands::applications::launch_application,
            commands::applications::run_application_as_admin,
            commands::icons::get_application_icon,
            commands::history::get_launch_history,
            commands::history::clear_launch_history,
            commands::preferences::get_app_preferences,
            commands::preferences::set_app_pinned,
            commands::preferences::set_app_hidden,
            commands::preferences::set_app_alias,
            commands::launcher::list_applications,
            commands::launcher::hide_launcher,
            commands::launcher::show_main_window,
            commands::launcher::get_launcher_shortcut,
            commands::launcher::open_launcher,
            commands::settings::get_settings,
            commands::settings::set_theme,
            commands::settings::set_language,
            commands::settings::set_history_enabled,
            commands::settings::set_launcher_shortcut,
            commands::settings::set_start_with_windows,
            commands::settings::set_glass_effect,
            commands::settings::set_store_apps,
            commands::settings::set_file_search,
            commands::settings::set_check_updates,
            commands::settings::set_opening_animation,
            commands::ask_pip::ask_pip,
            commands::ask_pip::set_ask_pip,
            commands::app_details::get_app_details,
            commands::app_details::uninstall_application,
            commands::app_details::get_open_uninstaller,
            commands::screen_time::get_screen_time,
            commands::screen_time::set_screen_time,
            commands::app_alerts::get_app_updates,
            commands::app_alerts::set_update_alerts,
            commands::app_alerts::set_app_update_alerts,
            commands::security::get_security,
            commands::security::start_quick_check,
            commands::security::start_whole_check,
            commands::security::check_chosen,
            commands::security::stop_check,
            commands::security::show_harmful_file,
            commands::security::remove_harmful_file,
            commands::security::ignore_harmful_file,
            commands::security::open_windows_security,
            commands::security::set_check_downloads,
            commands::app_care::get_battery_use,
            commands::app_care::close_application,
            commands::app_care::set_storage_alerts,
            commands::app_care::set_storage_alert_percent,
            commands::app_care::set_battery_alerts,
            commands::app_care::set_battery_use,
            commands::app_care::set_auto_close,
            commands::app_care::set_auto_close_hours,
            commands::app_care::set_app_kept_open,
            commands::launcher_tools::run_pc_command,
            commands::launcher_tools::search_web,
            commands::launcher_tools::set_pc_commands,
            commands::launcher_tools::set_web_search,
            commands::launcher_tools::set_search_engine,
            commands::clipboard::list_clips,
            commands::clipboard::get_clip_thumbnail,
            commands::clipboard::paste_clip,
            commands::clipboard::copy_clip,
            commands::clipboard::set_clip_kept,
            commands::clipboard::remove_clip,
            commands::clipboard::clear_clips,
            commands::clipboard::set_clipboard_history,
            commands::clipboard::list_clipboard_apps,
            commands::clipboard::set_clipboard_app_ignored,
            commands::launcher_items::get_launcher_items,
            commands::launcher_items::save_snippet,
            commands::launcher_items::save_workspace,
            commands::launcher_items::add_note,
            commands::launcher_items::save_site,
            commands::launcher_items::open_site,
            commands::launcher_items::add_reminder,
            commands::launcher_items::remove_launcher_item,
            commands::launcher_items::pick_workspace_folder,
            commands::launcher_items::paste_snippet,
            commands::launcher_items::copy_snippet,
            commands::launcher_items::open_workspace_item,
            commands::quick_tools::get_previous_window,
            commands::quick_tools::move_window,
            commands::quick_tools::set_window_on_top,
            commands::quick_tools::get_music,
            commands::quick_tools::get_music_picture,
            commands::quick_tools::control_music,
            commands::quick_tools::paste_emoji,
            commands::quick_tools::copy_private_text,
            commands::quick_tools::get_copied_link,
            commands::quick_tools::get_levels,
            commands::quick_tools::set_level,
            commands::quick_tools::get_pc_facts,
            commands::quick_tools::show_app_in_folder,
            commands::quick_tools::copy_app_path,
            commands::quick_tools::copy_file_path,
            commands::quick_tools::copy_file,
            commands::quick_tools::set_workspaces,
            commands::quick_tools::set_conversions,
            commands::quick_tools::set_quick_tools,
            commands::bookmarks::refresh_bookmarks,
            commands::bookmarks::search_bookmarks,
            commands::bookmarks::open_bookmark,
            commands::bookmarks::set_bookmarks,
            commands::screen_tools::start_screen_tool,
            commands::screen_tools::get_screen_copy,
            commands::screen_tools::show_screen_tool,
            commands::screen_tools::close_screen_tool,
            commands::screen_tools::copy_text_from_picture,
            commands::screen_tools::shrink_screen_tool,
            commands::file_preview::get_file_preview,
            commands::file_preview::get_file_picture,
            commands::file_preview::set_file_previews,
            commands::batch_files::get_batch_files,
            commands::batch_files::pick_batch_files,
            commands::batch_files::preview_batch,
            commands::batch_files::run_batch,
            commands::batch_files::undo_batch,
            commands::app_installs::search_installable,
            commands::app_installs::list_app_updates,
            commands::app_installs::get_install_job,
            commands::app_installs::install_apps,
            commands::app_installs::close_install_window,
            commands::app_installs::set_app_installs,
            commands::pictures::copy_picture,
            commands::pictures::save_picture,
            commands::quick_tools::set_pip_outfit,
            commands::quick_tools::set_tour_done,
            commands::disk_space::get_disk_space,
            commands::disk_space::recycle_files,
            commands::disk_space::delete_temporary_files,
            commands::timers::list_timers,
            commands::timers::start_timer,
            commands::timers::remove_timer,
            commands::timers::extend_timer,
            commands::timers::pause_timer,
            commands::updates::check_for_update,
            commands::updates::install_update,
            commands::updates::cancel_update,
            commands::updates::open_release_page,
            commands::quick_search::refresh_file_index,
            commands::quick_search::search_files,
            commands::quick_search::open_file,
            commands::quick_search::show_file_in_folder,
            commands::quick_search::list_open_windows,
            commands::quick_search::switch_to_window,
            commands::quick_search::open_windows_setting,
            commands::processes::list_processes,
            commands::system::get_system_metrics
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn remove_startup_entry_flag_must_be_the_only_argument() {
        assert!(is_remove_startup_entry_request(args(&[
            "--remove-startup-entry"
        ])));

        assert!(!is_remove_startup_entry_request(args(&[])));
        assert!(!is_remove_startup_entry_request(args(&["--autostart"])));
        assert!(!is_remove_startup_entry_request(args(&[
            "--remove-startup-entry",
            "--autostart"
        ])));
        assert!(!is_remove_startup_entry_request(args(&[
            "--autostart",
            "--remove-startup-entry"
        ])));
        assert!(!is_remove_startup_entry_request(args(&[
            "--REMOVE-STARTUP-ENTRY"
        ])));
        assert!(!is_remove_startup_entry_request(args(&[
            "--remove-startup-entry="
        ])));
    }
}
