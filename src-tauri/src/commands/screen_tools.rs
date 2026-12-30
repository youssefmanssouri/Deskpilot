//! Screenshots, the colour picker and copying text from the screen.
//!
//! The screen is copied once, into memory, and shown in a window over it where the user works.
//! The copy is dropped when that window closes. Nothing is saved unless the user saves it.

use crate::commands::pictures::png_of;
use crate::commands::quick_tools::check_enabled;
use crate::commands::timers::move_to_corner;
use crate::core::clipboard_history::ClipContent;
use crate::core::launcher::LAUNCHER_WINDOW_LABEL;
use crate::core::settings::SettingsStore;
use crate::error::{DomainError, IpcErrorDto};
use serde::Deserialize;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;
use tauri::ipc::{Request, Response};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

pub const SCREEN_WINDOW_LABEL: &str = "screen";
/// How long Windows takes to draw what was behind the launcher.
const LAUNCHER_GONE: Duration = Duration::from_millis(200);
/// The small window that says what was copied.
const DONE_SIZE: LogicalSize<f64> = LogicalSize::new(380.0, 150.0);

/// The picture being worked on, as a `.bmp` file.
#[derive(Default)]
pub struct ScreenCopy(Mutex<Vec<u8>>);

impl ScreenCopy {
    pub fn set(&self, file: Vec<u8>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = file;
    }
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScreenTool {
    Screenshot,
    Color,
    Text,
}

impl ScreenTool {
    fn page(self) -> &'static str {
        match self {
            Self::Screenshot => "index.html?window=screen&tool=screenshot",
            Self::Color => "index.html?window=screen&tool=color",
            Self::Text => "index.html?window=screen&tool=text",
        }
    }
}

fn no_window(err: &tauri::Error) -> DomainError {
    eprintln!("[DeskPilot] The screen tool could not be shown: {err}");
    DomainError::OperationFailed("This tool couldn't be opened.".to_string())
}

/// Copies the screen the pointer is on and opens a tool over it.
#[tauri::command(async)]
pub fn start_screen_tool<R: Runtime>(
    app: AppHandle<R>,
    settings: State<'_, SettingsStore>,
    copy: State<'_, ScreenCopy>,
    tool: ScreenTool,
) -> Result<(), IpcErrorDto> {
    check_enabled(&settings)?;
    if let Some(open) = app.get_webview_window(SCREEN_WINDOW_LABEL) {
        let _ = open.destroy();
        // The next one has the same name, so it has to wait until this one is gone.
        for _ in 0..40 {
            if app.get_webview_window(SCREEN_WINDOW_LABEL).is_none() {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    if let Some(launcher) = app.get_webview_window(LAUNCHER_WINDOW_LABEL) {
        let _ = launcher.hide();
    }
    std::thread::sleep(LAUNCHER_GONE);
    let screen = crate::platform::capture_screen()?;
    copy.set(screen.picture.bmp());

    let window = WebviewWindowBuilder::new(
        &app,
        SCREEN_WINDOW_LABEL,
        WebviewUrl::App(tool.page().into()),
    )
    .title("DeskPilot screen tools")
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| no_window(&e))?;
    let place = PhysicalPosition::new(screen.left, screen.top);
    let size = PhysicalSize::new(screen.picture.width, screen.picture.height);
    // Twice: moving to a screen with another scale changes the size of a window.
    for _ in 0..2 {
        window
            .set_position(place)
            .and_then(|()| window.set_size(size))
            .map_err(|e| no_window(&e))?;
    }
    Ok(())
}

/// The copied screen as a `.bmp` file.
#[tauri::command(async)]
pub fn get_screen_copy(copy: State<'_, ScreenCopy>) -> Response {
    Response::new(
        copy.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone(),
    )
}

/// Called by the page once the copied screen is drawn, so that nothing flashes.
#[tauri::command]
pub fn show_screen_tool<R: Runtime>(window: WebviewWindow<R>) {
    if window.label() == SCREEN_WINDOW_LABEL {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn close_screen_tool<R: Runtime>(app: AppHandle<R>) {
    if let Some(window) = app.get_webview_window(SCREEN_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

/// Reads the text in a picture (sent as a PNG) and copies it. Empty when there was none.
#[tauri::command(async)]
pub fn copy_text_from_picture<R: Runtime>(
    window: WebviewWindow<R>,
    settings: State<'_, SettingsStore>,
    request: Request<'_>,
) -> Result<String, IpcErrorDto> {
    check_enabled(&settings)?;
    let picture = crate::platform::decode_picture(png_of(&request)?, None)?;
    let text = crate::platform::read_text(picture)?;
    if !text.is_empty() {
        let handle = window.hwnd().map_or(0, |handle| handle.0 as usize);
        crate::platform::write_clipboard(handle, &ClipContent::Text(text.clone()))?;
    }
    Ok(text)
}

/// Turns the window over the screen into a small message in the corner.
#[tauri::command]
pub fn shrink_screen_tool<R: Runtime>(window: WebviewWindow<R>, copy: State<'_, ScreenCopy>) {
    if window.label() == SCREEN_WINDOW_LABEL {
        copy.set(Vec::new());
        let _ = window.set_size(DONE_SIZE);
        let _ = move_to_corner(&window);
    }
}
