//! Looks after the PC in the background: counts which apps use the battery, reminds about a full
//! drive, and closes apps nobody uses if the user turned that on.

use crate::commands::app_alerts::{is_french, show};
use crate::commands::screen_time::AppFinder;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::app_work::{ProcessWork, Work, is_busy, work_between};
use crate::core::auto_close::{AppName, AutoClose, HOURS, OpenApp, Step};
use crate::core::battery_use::{BatteryMeter, BatteryStore, Charge, OTHER_ID};
use crate::core::reminders::{
    Reminder, ReminderDays, STORAGE_PERCENTS, format_space, fullest_drive,
};
use crate::core::settings::{MAX_KEPT_OPEN, Settings, SettingsStore};
use crate::error::{DomainError, IpcErrorDto};
use crate::models::DriveMetrics;
use crate::platform::{self, Notification, OpenWindow};
use crate::security::InputGuard;
use crate::state::AppState;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime, State};

const LOOK_EVERY: Duration = Duration::from_secs(5);
/// After sleep the clock jumps ahead. Nobody used the PC in between.
const LONGEST_STEP: Duration = Duration::from_secs(10);
const COUNT_EVERY_SECONDS: u64 = 60;
const LOOK_AT_DRIVES_EVERY: u32 = 10;
const FREE_UP: &str = "free-up";
const SEE_BATTERY: &str = "see-battery";
const CLOSE_TAG: &str = "close-apps";
const CLOSE_NOW: &str = "close-now";
const KEEP_OPEN: &str = "keep-open";

/// Shared with the buttons of the notification.
#[derive(Default)]
pub struct AutoCloseState(Mutex<AutoClose>);

impl AutoCloseState {
    fn lock(&self) -> MutexGuard<'_, AutoClose> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Only in test builds: a number the real-app checks set, because "4 hours" and a battery can't be
/// had there. A release has none of this.
#[cfg(debug_assertions)]
fn test_number(name: &str) -> Option<u64> {
    std::env::var(name).ok()?.parse().ok()
}

/// How much faster the time passes in which an app is not used.
fn test_speed() -> u64 {
    #[cfg(debug_assertions)]
    if let Some(speed) = test_number("DESKPILOT_TEST_SPEED") {
        return speed;
    }
    1
}

/// The battery while the PC runs on it. In a test, one that loses so many percent an hour.
fn battery_charge() -> Option<Charge> {
    #[cfg(debug_assertions)]
    if let Some(percent) = test_number("DESKPILOT_TEST_BATTERY") {
        static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        let seconds = START.get_or_init(Instant::now).elapsed().as_secs();
        let gone = u32::try_from(seconds * percent / 36).unwrap_or(u32::MAX);
        return Some(Charge {
            left: 9_500_u32.saturating_sub(gone),
            full: 10_000,
        });
    }
    platform::battery_charge()
}

fn battery() -> Option<BatteryDto> {
    #[cfg(debug_assertions)]
    if test_number("DESKPILOT_TEST_BATTERY").is_some() {
        return battery_charge().map(|c| BatteryDto {
            percent: u8::try_from(c.left / 100).unwrap_or(100),
            plugged_in: false,
            minutes_left: None,
        });
    }
    platform::battery().map(|b| BatteryDto {
        percent: b.percent,
        plugged_in: b.plugged_in,
        minutes_left: b.minutes_left,
    })
}

/// Open windows by the app in the list they belong to.
fn windows_by_app(state: &AppState, finder: &mut AppFinder) -> BTreeMap<String, Vec<OpenWindow>> {
    let mut apps: BTreeMap<String, Vec<OpenWindow>> = BTreeMap::new();
    for window in platform::list_open_windows() {
        let id = platform::app_of_process(window.process_id)
            .and_then(|program| finder.find(state, program));
        if let Some(id) = id {
            apps.entry(id).or_default().push(window);
        }
    }
    apps
}

/// Asks every window of an app to close. Returns how many were asked.
fn ask_app_to_close<R: Runtime>(app: &AppHandle<R>, id: &str) -> usize {
    windows_by_app(&app.state::<AppState>(), &mut AppFinder::default())
        .remove(id)
        .unwrap_or_default()
        .iter()
        .filter(|window| platform::ask_to_close(window))
        .count()
}

fn name_of<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<String> {
    let found = app.state::<AppState>().get_application(id).ok()??;
    Some(found.display_name)
}

fn storage_notification(drive: &DriveMetrics, french: bool) -> Notification {
    let letter = drive.root_path.trim_end_matches('\\');
    let left = format_space(drive.available_bytes, french);
    let total = format_space(drive.total_bytes, french);
    let (title, text, button, later) = if french {
        (
            format!("Le disque {letter} est presque plein"),
            format!("Il reste {left} sur {total}."),
            "Libérer de l'espace",
            "Plus tard",
        )
    } else {
        (
            format!("Drive {letter} is almost full"),
            format!("{left} of {total} left."),
            "Free up space",
            "Later",
        )
    };
    Notification {
        tag: "storage",
        title,
        text,
        button: (button.to_string(), FREE_UP),
        later: later.to_string(),
        later_answer: None,
    }
}

fn battery_notification(name: &str, percent: u32, french: bool) -> Notification {
    let (title, text, button, later) = if french {
        (
            format!("{name} vide la batterie"),
            format!("Environ {percent} % de la batterie en 30 minutes."),
            "Voir la batterie",
            "Plus tard",
        )
    } else {
        (
            format!("{name} drains the battery"),
            format!("About {percent}% of the battery in 30 minutes."),
            "See battery use",
            "Later",
        )
    };
    Notification {
        tag: "battery",
        title,
        text,
        button: (button.to_string(), SEE_BATTERY),
        later: later.to_string(),
        later_answer: None,
    }
}

fn close_notification(apps: &[AppName], hours: u8, french: bool) -> Notification {
    let names: Vec<&str> = apps.iter().map(|a| a.name.as_str()).collect();
    let names = names.join(", ");
    let (title, text, button, later) = match (apps.len(), french) {
        (1, false) => (
            format!("{names} closes in 10 minutes"),
            format!("You haven't used it for almost {hours} hours."),
            "Close now",
            "Keep it open",
        ),
        (1, true) => (
            format!("{names} se ferme dans 10 minutes"),
            format!("Vous ne l'avez pas utilisé depuis presque {hours} heures."),
            "Fermer",
            "Garder ouvert",
        ),
        (count, false) => (
            format!("{count} apps close in 10 minutes"),
            format!("You haven't used them for almost {hours} hours: {names}."),
            "Close now",
            "Keep them open",
        ),
        (count, true) => (
            format!("{count} applications se ferment dans 10 minutes"),
            format!("Vous ne les avez pas utilisées depuis presque {hours} heures : {names}."),
            "Fermer",
            "Garder ouvertes",
        ),
    };
    Notification {
        tag: CLOSE_TAG,
        title,
        text,
        button: (button.to_string(), CLOSE_NOW),
        later: later.to_string(),
        later_answer: Some(KEEP_OPEN),
    }
}

fn close_apps<R: Runtime>(app: &AppHandle<R>, apps: &[AppName]) {
    for closing in apps {
        ask_app_to_close(app, &closing.id);
    }
}

fn warn<R: Runtime>(app: &AppHandle<R>, number: u32, apps: &[AppName], hours: u8) {
    let notification = close_notification(apps, hours, is_french(app));
    let handle = app.clone();
    let shown =
        platform::show_notification(&app.config().identifier, &notification, move |choice| {
            let auto = handle.state::<AutoCloseState>();
            match choice.as_str() {
                CLOSE_NOW => {
                    let apps = auto.lock().close_now(number);
                    let handle = handle.clone();
                    std::thread::spawn(move || close_apps(&handle, &apps));
                }
                // A click next to the buttons is not a yes.
                _ => auto.lock().keep(number),
            }
        });
    if shown.is_err() {
        app.state::<AutoCloseState>().lock().take_back(number);
    }
}

fn close_unused<R: Runtime>(
    app: &AppHandle<R>,
    settings: &Settings,
    finder: &mut AppFinder,
    seconds: u64,
    processes: &[ProcessWork],
    work: &HashMap<u32, Work>,
) {
    let state = app.state::<AppState>();
    let sound = platform::processes_with_sound();
    let front = platform::app_in_front().and_then(|front| finder.find(&state, front));
    let open: Vec<OpenApp> = windows_by_app(&state, finder)
        .into_iter()
        .filter_map(|(id, windows)| {
            let roots: Vec<u32> = windows.iter().map(|w| w.process_id).collect();
            let is_in_use = front.as_ref() == Some(&id)
                || settings.kept_open.contains(&id)
                || windows.iter().any(platform::is_full_screen)
                || is_busy(&roots, processes, work, seconds, sound.as_ref());
            Some(OpenApp {
                name: name_of(app, &id)?,
                id,
                is_in_use,
            })
        })
        .collect();
    // Someone must be there to see the message.
    let can_warn = !platform::is_user_away() && platform::can_notify_now(&app.config().identifier);
    let hours = settings.auto_close_hours;
    #[cfg(debug_assertions)]
    {
        let apps: Vec<_> = open.iter().map(|a| (&a.name, a.is_in_use)).collect();
        let has_sound = sound.is_some();
        platform::test_log(&format!(
            "can warn: {can_warn}; sound known: {has_sound}; in use: {apps:?}"
        ));
    }
    let step =
        app.state::<AutoCloseState>()
            .lock()
            .look(seconds * test_speed(), &open, hours, can_warn);
    match step {
        Step::Nothing => {}
        Step::Warn(number, apps) => warn(app, number, &apps, hours),
        Step::Close(apps) => close_apps(app, &apps),
    }
}

/// Processor time per app in the list, and of the whole PC, since the look before.
fn count_battery<R: Runtime>(
    app: &AppHandle<R>,
    meter: &mut BatteryMeter,
    finder: &mut AppFinder,
    seconds: u64,
    work: &HashMap<u32, Work>,
    total: u64,
) {
    let Some(charge) = battery_charge() else {
        meter.reset();
        return;
    };
    let state = app.state::<AppState>();
    let mut by_app: HashMap<String, u64> = HashMap::new();
    for (process_id, work) in work.iter().filter(|(_, w)| w.cpu > 0) {
        let id =
            platform::app_of_process(*process_id).and_then(|program| finder.find(&state, program));
        if let Some(id) = id {
            *by_app.entry(id).or_default() += work.cpu;
        }
    }
    let store = &app.state::<BatteryStore>().0;
    for (id, used) in meter.look(seconds, charge, &by_app, total) {
        store.add(platform::local_day(), &id, used);
    }
    let _ = store.save();
    #[cfg(debug_assertions)]
    platform::test_log(&format!("battery work: {by_app:?} of {total}"));
}

fn remind_about_battery<R: Runtime>(app: &AppHandle<R>, meter: &BatteryMeter) {
    let days = app.state::<ReminderDays>();
    let today = platform::local_day();
    if !days.is_due(Reminder::Battery, today) {
        return;
    }
    if let Some(drain) = meter.drain()
        && let Some(name) = name_of(app, &drain.application_id)
    {
        days.set_done(Reminder::Battery, today);
        let notification = battery_notification(&name, drain.percent, is_french(app));
        show(app, &notification, "battery", None);
    }
}

fn remind_about_storage<R: Runtime>(app: &AppHandle<R>, percent: u8) {
    let days = app.state::<ReminderDays>();
    let today = platform::local_day();
    if !days.is_due(Reminder::Storage, today) {
        return;
    }
    let drives = platform::WindowsSystemProvider::query_drives().unwrap_or_default();
    if let Some(drive) = fullest_drive(&drives, percent) {
        days.set_done(Reminder::Storage, today);
        show(
            app,
            &storage_notification(drive, is_french(app)),
            "files",
            None,
        );
    }
}

/// Processor time the whole PC worked so far, in 100 nanoseconds.
fn whole_work() -> u64 {
    platform::WindowsSystemProvider::query_system_times()
        .map(|t| (t.kernel_time + t.user_time).saturating_sub(t.idle_time))
        .unwrap_or_default()
}

/// Runs as long as DeskPilot does, also in the tray.
pub fn watch_apps<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        let mut finder = AppFinder::default();
        let mut meter = BatteryMeter::default();
        let mut before: Option<(Vec<ProcessWork>, u64)> = None;
        let mut last_look = Instant::now();
        let mut seconds = 0;
        let mut minutes: u32 = 0;
        let mut looked_below = None;
        loop {
            std::thread::sleep(LOOK_EVERY);
            let step = last_look.elapsed();
            last_look = Instant::now();
            if step > LONGEST_STEP {
                // The PC slept, so what was counted before says nothing about now.
                meter.reset();
                before = None;
            }
            seconds += step.min(LONGEST_STEP).as_secs_f64().round() as u64;
            let Ok(settings) = app.state::<SettingsStore>().get() else {
                continue;
            };
            if settings.auto_close
                && let Some(front) = platform::app_in_front()
                && let Some(id) = finder.find(&app.state::<AppState>(), front)
            {
                app.state::<AutoCloseState>().lock().touch(&id);
            }
            if seconds < COUNT_EVERY_SECONDS {
                continue;
            }
            let below = settings
                .storage_alerts
                .then_some(settings.storage_alert_percent);
            // A new choice counts at once, not at the next round.
            if let Some(percent) = below
                && (below != looked_below || minutes.is_multiple_of(LOOK_AT_DRIVES_EVERY))
            {
                remind_about_storage(&app, percent);
            }
            looked_below = below;
            minutes = minutes.wrapping_add(1);
            if !settings.auto_close {
                *app.state::<AutoCloseState>().lock() = AutoClose::default();
            }
            let counts_battery = settings.battery_use && battery_charge().is_some();
            if !counts_battery {
                meter.reset();
            }
            if settings.auto_close || counts_battery {
                let now = (platform::process_work(), whole_work());
                if let Some((processes, total)) = &before {
                    let work = work_between(processes, &now.0);
                    let total = now.1.saturating_sub(*total);
                    if counts_battery {
                        count_battery(&app, &mut meter, &mut finder, seconds, &work, total);
                        if settings.battery_alerts {
                            remind_about_battery(&app, &meter);
                        }
                    }
                    if settings.auto_close {
                        close_unused(&app, &settings, &mut finder, seconds, &now.0, &work);
                    }
                }
                before = Some(now);
            } else {
                before = None;
            }
            // Closed, used again or switched off: the message must not stay and hide the next one.
            if !app.state::<AutoCloseState>().lock().is_warning() {
                platform::hide_notification(&app.config().identifier, CLOSE_TAG);
            }
            seconds = 0;
        }
    });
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
pub struct AppBatteryUseDto {
    /// `None` for Windows and everything that is not in the app list.
    pub application_id: Option<String>,
    pub name: Option<String>,
    /// Hundredths of a percent of a full battery per day, the last one is today.
    pub used: Vec<u32>,
    /// It has a window that can be asked to close.
    pub is_open: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatteryUseDto {
    pub is_enabled: bool,
    /// `None` on a PC without a battery.
    pub battery: Option<BatteryDto>,
    pub apps: Vec<AppBatteryUseDto>,
}

#[tauri::command(async)]
pub fn get_battery_use<R: Runtime>(app: AppHandle<R>) -> Result<BatteryUseDto, IpcErrorDto> {
    let used = app.state::<BatteryStore>().0.week(platform::local_day());
    let open = if used.is_empty() {
        BTreeMap::new()
    } else {
        windows_by_app(&app.state::<AppState>(), &mut AppFinder::default())
    };
    let apps = used
        .into_iter()
        .filter_map(|entry| {
            let id = entry.application_id;
            let is_other = id == OTHER_ID;
            let name = name_of(&app, &id);
            // An app that was removed is not shown.
            (is_other || name.is_some()).then(|| AppBatteryUseDto {
                is_open: open.contains_key(&id),
                application_id: (!is_other).then_some(id),
                name,
                used: entry.seconds,
            })
        })
        .collect();
    Ok(BatteryUseDto {
        is_enabled: app.state::<SettingsStore>().get()?.battery_use,
        battery: battery(),
        apps,
    })
}

/// Asks an app to close, like its own X button.
#[tauri::command(async)]
pub fn close_application<R: Runtime>(
    app: AppHandle<R>,
    application_id: String,
) -> Result<(), IpcErrorDto> {
    InputGuard::validate_application_id(&application_id)?;
    if ask_app_to_close(&app, &application_id) > 0 {
        return Ok(());
    }
    Err(
        DomainError::OperationFailed("This app has no window that can be closed now.".to_string())
            .into(),
    )
}

#[tauri::command]
pub fn set_storage_alerts<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.storage_alerts = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_storage_alert_percent<R: Runtime>(
    app: AppHandle<R>,
    percent: u8,
) -> Result<SettingsDto, IpcErrorDto> {
    if !STORAGE_PERCENTS.contains(&percent) {
        return Err(
            DomainError::InvalidInput("Choose one of the listed values.".to_string()).into(),
        );
    }
    app.state::<SettingsStore>()
        .update(|s| s.storage_alert_percent = percent)?;
    notify(&app)
}

#[tauri::command]
pub fn set_battery_alerts<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.battery_alerts = enabled)?;
    notify(&app)
}

/// Turning it off also deletes what was counted, as the Settings page says.
#[tauri::command]
pub fn set_battery_use<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.battery_use = enabled)?;
    let store = app.state::<BatteryStore>();
    store.0.set_enabled(enabled);
    if !enabled {
        store.0.clear()?;
    }
    notify(&app)
}

#[tauri::command]
pub fn set_auto_close<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.auto_close = enabled)?;
    // Every app starts its time again, and a warning that is still shown closes nothing.
    *app.state::<AutoCloseState>().lock() = AutoClose::default();
    notify(&app)
}

#[tauri::command]
pub fn set_auto_close_hours<R: Runtime>(
    app: AppHandle<R>,
    hours: u8,
) -> Result<SettingsDto, IpcErrorDto> {
    if !HOURS.contains(&hours) {
        return Err(
            DomainError::InvalidInput("Choose one of the listed values.".to_string()).into(),
        );
    }
    app.state::<SettingsStore>()
        .update(|s| s.auto_close_hours = hours)?;
    notify(&app)
}

/// Adds an app to "Always keep open", or takes it out.
#[tauri::command]
pub fn set_app_kept_open<R: Runtime>(
    app: AppHandle<R>,
    settings: State<'_, SettingsStore>,
    application_id: String,
    kept: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    InputGuard::validate_application_id(&application_id)?;
    if kept && settings.get()?.kept_open.len() >= MAX_KEPT_OPEN {
        return Err(DomainError::InvalidInput("The list is full.".to_string()).into());
    }
    settings.update(|s| {
        s.kept_open.retain(|id| *id != application_id);
        if kept {
            s.kept_open.push(application_id.clone());
        }
    })?;
    notify(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apps(names: &[&str]) -> Vec<AppName> {
        names
            .iter()
            .map(|name| AppName {
                id: name.to_string(),
                name: name.to_string(),
            })
            .collect()
    }

    #[test]
    fn asks_before_an_app_is_closed() {
        let n = close_notification(&apps(&["Brave"]), 4, false);
        assert_eq!(n.title, "Brave closes in 10 minutes");
        assert_eq!(n.button.1, CLOSE_NOW);
        assert_eq!(n.later_answer, Some(KEEP_OPEN));
        let n = close_notification(&apps(&["A", "B"]), 2, true);
        assert_eq!(n.title, "2 applications se ferment dans 10 minutes");
        assert!(n.text.ends_with("A, B."));
    }

    #[test]
    fn says_how_much_space_is_left() {
        const GB: u64 = 1024 * 1024 * 1024;
        let drive = DriveMetrics {
            root_path: "C:\\".to_string(),
            volume_name: String::new(),
            file_system: "NTFS".to_string(),
            total_bytes: 254 * GB,
            available_bytes: 9 * GB,
            used_bytes: 245 * GB,
            used_percent: 96.0,
        };
        let n = storage_notification(&drive, false);
        assert_eq!(n.title, "Drive C: is almost full");
        assert_eq!(n.text, "9.0 GB of 254 GB left.");
        let n = storage_notification(&drive, true);
        assert_eq!(n.text, "Il reste 9,0 Go sur 254 Go.");
    }

    #[test]
    fn says_which_app_drains_the_battery() {
        let n = battery_notification("Brave", 9, false);
        assert_eq!(n.title, "Brave drains the battery");
        assert_eq!(n.text, "About 9% of the battery in 30 minutes.");
    }

    #[test]
    fn lists_open_windows_without_a_list_of_apps() {
        let state = AppState::new("DeskPilot", "0.1.0");
        assert!(windows_by_app(&state, &mut AppFinder::default()).is_empty());
        assert!(whole_work() > 0);
    }
}
