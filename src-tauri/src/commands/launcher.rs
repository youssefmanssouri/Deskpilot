use crate::core::launcher::{
    LAUNCHER_SHOWN_EVENT, LAUNCHER_WINDOW_LABEL, LauncherShortcutState, NAVIGATE_EVENT,
    ShortcutStatus, validate_navigate_request,
};
use crate::error::IpcErrorDto;
use crate::models::ApplicationDto;
use crate::state::AppState;
use crate::tray::{self, MAIN_WINDOW_LABEL};
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// The window the user was in when the launcher opened, so a copied item can be pasted there.
#[derive(Default)]
pub struct PreviousWindow(AtomicUsize);

impl PreviousWindow {
    pub fn get(&self) -> usize {
        self.0.load(Ordering::Relaxed)
    }
}

/// Shows the launcher centred and focused, or hides it if it is already visible.
/// Called by the global shortcut handler.
pub fn toggle_launcher<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(LAUNCHER_WINDOW_LABEL) else {
        return Ok(());
    };
    if window.is_visible()? {
        window.hide()?;
    } else {
        #[cfg(target_os = "windows")]
        app.state::<PreviousWindow>()
            .0
            .store(crate::platform::foreground_window(), Ordering::Relaxed);
        window.center()?;
        let _ = window.unminimize();
        window.show()?;
        let _ = window.set_focus();
        #[cfg(target_os = "windows")]
        {
            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow(hwnd.0 as _);
                }
            }
        }
        // Lets the page reset its query and refresh data each time it opens.
        window.emit(LAUNCHER_SHOWN_EVENT, ())?;
    }
    Ok(())
}

/// Registers `canonical` (e.g. "Ctrl+Alt+Space") as the global shortcut that toggles the
/// launcher. Returns the plugin's error text on failure (shortcut taken or reserved).
pub fn register_launcher_shortcut<R: Runtime>(
    app: &AppHandle<R>,
    canonical: &str,
) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(canonical, |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed
                && let Err(err) = toggle_launcher(app)
            {
                eprintln!("[DeskPilot] Failed to toggle quick launcher: {err}");
            }
        })
        .map_err(|e| e.to_string())
}

/// Unregisters a shortcut previously registered by DeskPilot. Errors are ignored: the
/// shortcut may already be gone, and there is nothing useful to report.
pub fn unregister_launcher_shortcut<R: Runtime>(app: &AppHandle<R>, canonical: &str) {
    let _ = app.global_shortcut().unregister(canonical);
}

fn hide_launcher_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(LAUNCHER_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

/// Returns the current in-memory catalog without rescanning. The launcher calls this
/// every time it opens, so it must stay cheap; an empty list means discovery has not
/// run yet and the caller should run `discover_applications` once.
#[tauri::command]
pub fn list_applications(state: State<'_, AppState>) -> Result<Vec<ApplicationDto>, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot().map_err(IpcErrorDto::from)?;
    Ok(apps.into_iter().map(ApplicationDto::from).collect())
}

/// Hides the launcher window (Esc, focus loss, or after a successful launch).
#[tauri::command]
pub fn hide_launcher<R: Runtime>(app: AppHandle<R>) {
    hide_launcher_window(&app);
}

/// Brings the main window to the front on a given view, optionally selecting an app,
/// and hides the launcher. The request is validated because it comes from a page.
#[tauri::command]
pub fn show_main_window<R: Runtime>(
    app: AppHandle<R>,
    view: String,
    application_id: Option<String>,
) -> Result<(), IpcErrorDto> {
    let request =
        validate_navigate_request(&view, application_id.as_deref()).map_err(IpcErrorDto::from)?;
    hide_launcher_window(&app);
    tray::show_main_window(&app).map_err(|_| IpcErrorDto {
        code: "UNAVAILABLE".to_string(),
        message: "The DeskPilot window could not be shown.".to_string(),
        details: None,
    })?;
    app.emit_to(MAIN_WINDOW_LABEL, NAVIGATE_EVENT, request)
        .map_err(|_| IpcErrorDto {
            code: "OPERATION_FAILED".to_string(),
            message: "The DeskPilot window could not be updated.".to_string(),
            details: None,
        })
}

/// Reports whether the global shortcut is active, so the UI can explain a conflict.
#[tauri::command]
pub fn get_launcher_shortcut(
    shortcut: State<'_, LauncherShortcutState>,
) -> Result<ShortcutStatus, IpcErrorDto> {
    shortcut.status().map_err(IpcErrorDto::from)
}
