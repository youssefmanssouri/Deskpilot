// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Run by the MSI on a full uninstall: remove this installation's own startup entry and
    // exit before Tauri starts, so no window, tray, WebView2 or single-instance hand-off.
    if deskpilot_lib::is_remove_startup_entry_request(std::env::args_os().skip(1)) {
        std::process::exit(
            deskpilot_lib::platform::windows::autostart::remove_startup_entry_for_uninstall(),
        );
    }
    deskpilot_lib::run()
}
