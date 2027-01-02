//! Tells the user about updates with a Windows notification: one for DeskPilot and one for all
//! other apps together. Nothing is updated without a click.

use crate::commands::applications::now_unix_ms;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::app_updates::{AppUpdatesDto, AppUpdatesStore, UpdateNotices};
use crate::core::launcher::{NAVIGATE_EVENT, NavigateRequest};
use crate::core::settings::{LanguagePreference, SettingsStore};
use crate::core::winget::{WingetAppDto, WingetStore, parse_updates};
use crate::error::{DomainError, IpcErrorDto};
use crate::platform::{self, Notification};
use crate::state::AppState;
use crate::tray::{self, MAIN_WINDOW_LABEL};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Sent when the list of app updates changed.
pub const APP_UPDATES_CHANGED_EVENT: &str = "deskpilot://app-updates-changed";
/// Sent after "See updates" in a notification.
pub const SHOW_APP_UPDATES_EVENT: &str = "deskpilot://show-app-updates";
/// Sent after "Update now" in a notification.
pub const UPDATE_NOW_EVENT: &str = "deskpilot://update-now";

const UPDATE_NOW: &str = "update";
const SEE_UPDATES: &str = "see-updates";
/// Leaves the first moments to the app list and its icons.
const FIRST_CHECK_AFTER: Duration = Duration::from_secs(20);
const LOOK_EVERY: Duration = Duration::from_secs(60);
const CHECK_EVERY_MS: u64 = 6 * 60 * 60 * 1000;
/// After an error, for example without internet.
const TRY_AGAIN_MS: u64 = 30 * 60 * 1000;

pub(super) fn is_french<R: Runtime>(app: &AppHandle<R>) -> bool {
    let language = app.state::<SettingsStore>().get().map(|s| s.language);
    match language.unwrap_or_default() {
        LanguagePreference::System => platform::windows_is_french(),
        LanguagePreference::En => false,
        LanguagePreference::Fr => true,
    }
}

fn deskpilot_notification(version: &str, french: bool) -> Notification {
    let (title, text, button, later) = if french {
        (
            format!("DeskPilot v{version} est prêt"),
            "DeskPilot se ferme, se met à jour et se rouvre ensuite.",
            "Mettre à jour",
            "Plus tard",
        )
    } else {
        (
            format!("DeskPilot v{version} is ready"),
            "DeskPilot closes, updates and then opens again.",
            "Update now",
            "Later",
        )
    };
    Notification {
        tag: "deskpilot-update",
        title,
        text: text.to_string(),
        button: (button.to_string(), UPDATE_NOW),
        later: later.to_string(),
        later_answer: None,
    }
}

fn apps_notification(updates: &[WingetAppDto], french: bool) -> Notification {
    const NAMED: usize = 3;
    let names: Vec<&str> = updates.iter().map(|u| u.name.as_str()).collect();
    let (title, text) = match names.as_slice() {
        [name] if french => (
            format!("{name} a une mise à jour"),
            format!("La version {} est prête.", updates[0].version),
        ),
        [name] => (
            format!("{name} has an update"),
            format!("Version {} is ready.", updates[0].version),
        ),
        _ => {
            let and = if french { "et" } else { "and" };
            let text = if names.len() > NAMED {
                let (shown, rest) = (names[..NAMED].join(", "), names.len() - NAMED);
                match (french, rest) {
                    (true, 1) => format!("{shown} et 1 autre."),
                    (true, _) => format!("{shown} et {rest} autres."),
                    (false, _) => format!("{shown} and {rest} more."),
                }
            } else {
                let (last, others) = names.split_last().unwrap_or((&"", &[]));
                format!("{} {and} {last}.", others.join(", "))
            };
            let title = if french {
                format!("{} applications ont une mise à jour", names.len())
            } else {
                format!("{} apps have updates", names.len())
            };
            (title, text)
        }
    };
    let (button, later) = if french {
        ("Voir les mises à jour", "Plus tard")
    } else {
        ("See updates", "Later")
    };
    Notification {
        tag: "app-updates",
        title,
        text,
        button: (button.to_string(), SEE_UPDATES),
        later: later.to_string(),
        later_answer: None,
    }
}

/// True while the user looks at DeskPilot, which shows its updates itself.
fn is_in_front<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
}

pub(super) fn show<R: Runtime>(
    app: &AppHandle<R>,
    notification: &Notification,
    view: &'static str,
    event: Option<&'static str>,
) {
    let handle = app.clone();
    let answer = notification.button.1;
    let shown =
        platform::show_notification(&app.config().identifier, notification, move |choice| {
            let _ = tray::show_main_window(&handle);
            if let Some(Ok(hwnd)) = handle
                .get_webview_window(MAIN_WINDOW_LABEL)
                .map(|w| w.hwnd())
            {
                let window = hwnd.0 as usize;
                std::thread::spawn(move || platform::bring_to_front(window));
            }
            let request = NavigateRequest {
                view: view.to_string(),
                application_id: None,
            };
            let _ = handle.emit_to(MAIN_WINDOW_LABEL, NAVIGATE_EVENT, request);
            if choice == answer
                && let Some(event) = event
            {
                let _ = handle.emit_to(MAIN_WINDOW_LABEL, event, ());
            }
        });
    if let Err(code) = shown {
        eprintln!("[DeskPilot] A notification could not be shown: {code}");
    }
}

/// Tells about a new DeskPilot, once per version.
pub fn notify_about_deskpilot<R: Runtime>(app: &AppHandle<R>, version: &str) {
    let is_wanted = app
        .state::<SettingsStore>()
        .get()
        .is_ok_and(|s| s.update_alerts);
    if is_wanted && !is_in_front(app) && app.state::<UpdateNotices>().is_new_version(version) {
        let notification = deskpilot_notification(version, is_french(app));
        show(app, &notification, "home", Some(UPDATE_NOW_EVENT));
    }
}

/// Asks winget which apps have a newer version, and remembers the answer.
pub fn refresh_app_updates<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<WingetAppDto>, DomainError> {
    let output = platform::winget_list(&["upgrade", "--source", "winget"])?;
    let updates = parse_updates(&output);
    app.state::<WingetStore>().remember(&updates);
    // DeskPilot updates itself in its own way.
    let others = updates
        .iter()
        .filter(|u| !u.name.eq_ignore_ascii_case("DeskPilot"))
        .cloned()
        .collect();
    app.state::<AppUpdatesStore>().set(others, now_unix_ms());
    let _ = app.emit(APP_UPDATES_CHANGED_EVENT, ());
    Ok(updates)
}

/// Looks for app updates every few hours while this is switched on.
pub fn watch_app_updates<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK_AFTER);
        let mut next_check_ms = 0;
        loop {
            let is_wanted = app
                .state::<SettingsStore>()
                .get()
                .is_ok_and(|s| s.app_installs && s.app_update_alerts);
            if is_wanted && now_unix_ms() >= next_check_ms {
                let is_done = refresh_app_updates(&app).is_ok();
                let wait = if is_done {
                    CHECK_EVERY_MS
                } else {
                    TRY_AGAIN_MS
                };
                next_check_ms = now_unix_ms() + wait;
            }
            if is_wanted && !is_in_front(&app) {
                tell_about_apps(&app);
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

fn tell_about_apps<R: Runtime>(app: &AppHandle<R>) {
    let updates = app.state::<AppUpdatesStore>().list();
    if app
        .state::<UpdateNotices>()
        .has_news(&updates, platform::local_day())
    {
        let notification = apps_notification(&updates, is_french(app));
        show(
            app,
            &notification,
            "applications",
            Some(SHOW_APP_UPDATES_EVENT),
        );
    }
}

/// The last answer of winget. Asks nobody.
#[tauri::command(async)]
pub fn get_app_updates(
    state: State<'_, AppState>,
    updates: State<'_, AppUpdatesStore>,
) -> Result<AppUpdatesDto, IpcErrorDto> {
    let (_, apps) = state.catalog_snapshot()?;
    Ok(updates.get(&apps))
}

#[tauri::command]
pub fn set_update_alerts<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.update_alerts = enabled)?;
    notify(&app)
}

#[tauri::command]
pub fn set_app_update_alerts<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.app_update_alerts = enabled)?;
    notify(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn updates(names: &[&str]) -> Vec<WingetAppDto> {
        names
            .iter()
            .map(|name| WingetAppDto {
                id: format!("Acme.{name}"),
                name: name.to_string(),
                publisher: "Acme".to_string(),
                version: "2.0".to_string(),
            })
            .collect()
    }

    #[test]
    fn names_a_few_apps_and_counts_the_rest() {
        let say = |names: &[&str], french| {
            let n = apps_notification(&updates(names), french);
            format!("{} | {}", n.title, n.text)
        };
        assert_eq!(
            say(&["A"], false),
            "A has an update | Version 2.0 is ready."
        );
        assert_eq!(say(&["A", "B"], false), "2 apps have updates | A and B.");
        assert_eq!(
            say(&["A", "B", "C"], false),
            "3 apps have updates | A, B and C."
        );
        assert_eq!(
            say(&["A", "B", "C", "D", "E"], false),
            "5 apps have updates | A, B, C and 2 more."
        );
        assert_eq!(
            say(&["A", "B", "C", "D"], true),
            "4 applications ont une mise à jour | A, B, C et 1 autre."
        );
    }

    #[test]
    fn tells_which_deskpilot_is_ready() {
        let n = deskpilot_notification("0.15.0", false);
        assert_eq!(n.title, "DeskPilot v0.15.0 is ready");
        assert_eq!(n.button, ("Update now".to_string(), UPDATE_NOW));
        let n = deskpilot_notification("0.15.0", true);
        assert_eq!(n.title, "DeskPilot v0.15.0 est prêt");
    }
}
