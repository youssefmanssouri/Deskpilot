//! Timers of the quick launcher, and the small window that says when one is over.

use crate::commands::applications::now_unix_ms;
use crate::commands::quick_tools::check_enabled;
use crate::core::LauncherItemsStore;
use crate::core::settings::SettingsStore;
use crate::core::timers::{TimerDto, TimerKind, TimerStore};
use crate::error::IpcErrorDto;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const TIMER_WINDOW_LABEL: &str = "timer";
/// The round clock shown while the user focuses.
pub const FOCUS_WINDOW_LABEL: &str = "focus";
/// Sent to every window when a timer starts, ends or is removed.
pub const TIMERS_CHANGED_EVENT: &str = "deskpilot://timers-changed";

const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 176.0;
const FOCUS_SIZE: f64 = 260.0;
/// Space between the window and the corner of the screen.
const MARGIN: f64 = 16.0;
/// How late a reminder can be shown.
const CHECK_REMINDERS_EVERY: Duration = Duration::from_secs(1);
const CHECK_EVERY: Duration = Duration::from_millis(250);

/// True while a thread is waiting for the next timer.
#[derive(Default)]
pub struct TimerClock(AtomicBool);

#[tauri::command]
pub fn list_timers(timers: State<'_, TimerStore>) -> Vec<TimerDto> {
    timers.list()
}

#[tauri::command(async)]
pub fn start_timer<R: Runtime>(
    app: AppHandle<R>,
    seconds: u64,
    label: String,
    focus: bool,
) -> Result<Vec<TimerDto>, IpcErrorDto> {
    check_enabled(&app.state::<SettingsStore>())?;
    let kind = if focus {
        TimerKind::Focus
    } else {
        TimerKind::Timer
    };
    let list = app
        .state::<TimerStore>()
        .start(kind, seconds, &label, now_unix_ms())?;
    changed(&app, &list);
    run_clock(&app);
    Ok(list)
}

/// Stops a running timer, or closes one that rang.
#[tauri::command(async)]
pub fn remove_timer<R: Runtime>(app: AppHandle<R>, id: String) -> Vec<TimerDto> {
    let list = app.state::<TimerStore>().remove(&id);
    changed(&app, &list);
    list
}

/// Shows saved reminders when their time comes, for as long as DeskPilot runs. Those missed
/// while it was closed are shown right away.
pub fn watch_reminders<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        loop {
            let now = now_unix_ms();
            let due = app
                .state::<LauncherItemsStore>()
                .take_due(now, crate::platform::add_local_days)
                .unwrap_or_default();
            if !due.is_empty() {
                let timers = app.state::<TimerStore>();
                for reminder in &due {
                    timers.show_reminder(&reminder.text, now);
                }
                ring(&app, &timers.list());
            }
            std::thread::sleep(CHECK_REMINDERS_EVERY);
        }
    });
}

/// "5 more minutes" on a timer that rang.
#[tauri::command(async)]
pub fn extend_timer<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    seconds: u64,
) -> Result<Vec<TimerDto>, IpcErrorDto> {
    let seconds = seconds.clamp(1, 3600);
    let list = app
        .state::<TimerStore>()
        .extend(&id, seconds, now_unix_ms())?;
    changed(&app, &list);
    run_clock(&app);
    Ok(list)
}

/// Pauses a timer, or lets it go on.
#[tauri::command(async)]
pub fn pause_timer<R: Runtime>(app: AppHandle<R>, id: String, paused: bool) -> Vec<TimerDto> {
    let list = app.state::<TimerStore>().pause(&id, paused, now_unix_ms());
    changed(&app, &list);
    run_clock(&app);
    list
}

/// Closing the round clock stops the focus time.
pub fn stop_focus<R: Runtime>(app: &AppHandle<R>) {
    let timers = app.state::<TimerStore>();
    for timer in timers.list() {
        if timer.kind == TimerKind::Focus && !timer.rung {
            timers.remove(&timer.id);
        }
    }
}

/// Closing the timer window is the same as answering "Done" to everything in it.
pub fn dismiss_rung<R: Runtime>(app: &AppHandle<R>) {
    let timers = app.state::<TimerStore>();
    let rung: Vec<String> = timers
        .list()
        .into_iter()
        .filter(|t| t.rung)
        .map(|t| t.id)
        .collect();
    for id in rung {
        timers.remove(&id);
    }
}

fn changed<R: Runtime>(app: &AppHandle<R>, list: &[TimerDto]) {
    let _ = app.emit(TIMERS_CHANGED_EVENT, list);
    update_focus_window(app, list);
    if !list.iter().any(|t| t.rung)
        && let Some(window) = app.get_webview_window(TIMER_WINDOW_LABEL)
    {
        let _ = window.destroy();
    }
}

/// Waits for the timers on one thread, which ends when none is running.
fn run_clock<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<TimerClock>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let timers = app.state::<TimerStore>();
        let clock = app.state::<TimerClock>();
        let is_running = || timers.is_running();
        loop {
            while is_running() {
                std::thread::sleep(CHECK_EVERY);
                if timers.ring(now_unix_ms()) {
                    ring(&app, &timers.list());
                }
            }
            clock.0.store(false, Ordering::SeqCst);
            // A timer that started in this very moment still counts on this thread.
            if !is_running() || clock.0.swap(true, Ordering::SeqCst) {
                return;
            }
        }
    });
}

fn ring<R: Runtime>(app: &AppHandle<R>, list: &[TimerDto]) {
    let _ = app.emit(TIMERS_CHANGED_EVENT, list);
    update_focus_window(app, list);
    crate::platform::play_notification_sound();
    if app.get_webview_window(TIMER_WINDOW_LABEL).is_some() {
        return;
    }
    // Does not take the keyboard away from what the user is doing.
    let window = WebviewWindowBuilder::new(
        app,
        TIMER_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=timer".into()),
    )
    .title("DeskPilot Timer")
    .inner_size(WIDTH, HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build();
    match window {
        Ok(window) => {
            let _ = move_to_corner(&window);
            let _ = window.show();
        }
        Err(err) => eprintln!("[DeskPilot] The timer window could not be shown: {err}"),
    }
}

/// Shows the round clock while there is time to focus, and closes it afterwards.
fn update_focus_window<R: Runtime>(app: &AppHandle<R>, list: &[TimerDto]) {
    let is_focusing = list.iter().any(|t| t.kind == TimerKind::Focus && !t.rung);
    let window = app.get_webview_window(FOCUS_WINDOW_LABEL);
    if !is_focusing {
        if let Some(window) = window {
            let _ = window.destroy();
        }
        return;
    }
    if window.is_some() {
        return;
    }
    let window = WebviewWindowBuilder::new(
        app,
        FOCUS_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=focus".into()),
    )
    .title("DeskPilot Focus")
    .inner_size(FOCUS_SIZE, FOCUS_SIZE)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build();
    match window {
        Ok(window) => {
            let _ = move_to_corner(&window);
            let _ = window.show();
        }
        Err(err) => eprintln!("[DeskPilot] The focus clock could not be shown: {err}"),
    }
}

/// Bottom right of the main screen, above the taskbar.
pub(super) fn move_to_corner<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else {
        return window.center();
    };
    let area = monitor.work_area();
    let size = window.outer_size()?;
    let margin = (MARGIN * monitor.scale_factor()).round() as i32;
    let edge = |start: i32, length: u32, own: u32| {
        start + i32::try_from(length.saturating_sub(own)).unwrap_or(0) - margin
    };
    window.set_position(PhysicalPosition::new(
        edge(area.position.x, area.size.width, size.width),
        edge(area.position.y, area.size.height, size.height),
    ))
}
