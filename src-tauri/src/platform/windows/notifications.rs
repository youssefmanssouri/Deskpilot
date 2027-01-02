//! Windows notifications, shown under DeskPilot's name.

use std::sync::{Mutex, PoisonError};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{
    NotificationSetting, ToastActivatedEventArgs, ToastNotification, ToastNotificationManager,
};
use windows::core::{HSTRING, IInspectable, Interface};
#[cfg(debug_assertions)]
use windows_sys::Win32::UI::Shell::QUNS_QUIET_TIME;
use windows_sys::Win32::UI::Shell::{QUNS_ACCEPTS_NOTIFICATIONS, SHQueryUserNotificationState};

/// What a click anywhere but on a button answers.
pub const OPENED: &str = "open";

/// They must stay in memory for their buttons to work. New ones replace old ones.
static SHOWN: Mutex<Vec<(String, ToastNotification)>> = Mutex::new(Vec::new());

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notification {
    /// A new notification replaces an older one with the same tag.
    pub tag: &'static str,
    pub title: String,
    pub text: String,
    /// Text of the button, and what it answers when it is pressed.
    pub button: (String, &'static str),
    /// Text of the second button. It only closes the notification, unless it has an answer.
    pub later: String,
    pub later_answer: Option<&'static str>,
}

fn escape(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&apos;".to_string(),
            other => other.to_string(),
        })
        .collect()
}

fn to_xml(notification: &Notification) -> String {
    let (later_answer, later_type) = match notification.later_answer {
        Some(answer) => (answer, "foreground"),
        None => ("dismiss", "system"),
    };
    format!(
        concat!(
            r#"<toast launch="{}"><visual><binding template="ToastGeneric">"#,
            "<text>{}</text><text>{}</text></binding></visual><actions>",
            r#"<action content="{}" arguments="{}" activationType="foreground"/>"#,
            r#"<action content="{}" arguments="{}" activationType="{}"/>"#,
            r#"</actions><audio silent="true"/></toast>"#
        ),
        OPENED,
        escape(&notification.title),
        escape(&notification.text),
        escape(&notification.button.0),
        escape(notification.button.1),
        escape(&notification.later),
        escape(later_answer),
        later_type,
    )
}

fn build(notification: &Notification) -> windows::core::Result<ToastNotification> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(to_xml(notification)))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.SetTag(&HSTRING::from(notification.tag))?;
    Ok(toast)
}

/// Shows a notification. `app_id` is the one on DeskPilot's Start menu shortcut. Windows decides
/// whether it appears: the user can switch notifications off there. Nothing is played aloud.
pub fn show_notification(
    app_id: &str,
    notification: &Notification,
    on_choice: impl Fn(String) + Send + 'static,
) -> Result<(), String> {
    let show = || -> windows::core::Result<()> {
        let toast = build(notification)?;
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_, args| {
                let choice = args.ok()?.cast::<ToastActivatedEventArgs>()?.Arguments()?;
                on_choice(choice.to_string());
                Ok(())
            },
        ))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?
            .Show(&toast)?;
        let mut shown = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
        shown.retain(|(tag, _)| tag != notification.tag);
        shown.push((notification.tag.to_string(), toast));
        Ok(())
    };
    let shown = show().map_err(|e| format!("{:#010x}", e.code().0));
    #[cfg(debug_assertions)]
    test_log(&format!("notification {}: {shown:?}", notification.tag));
    shown
}

/// Takes a notification of DeskPilot off the screen when what it says is no longer true.
pub fn hide_notification(app_id: &str, tag: &str) {
    let toasts: Vec<_> = {
        let mut shown = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
        shown.extract_if(.., |(shown, _)| shown == tag).collect()
    };
    for (_, toast) in toasts {
        // An error means it is already gone.
        let _ = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))
            .and_then(|notifier| notifier.Hide(&toast));
    }
}

/// Writes down what the test of the real app needs to know. Not in a released version.
#[cfg(debug_assertions)]
pub fn test_log(line: &str) {
    use std::io::Write;
    let Ok(path) = std::env::var("DESKPILOT_TEST_LOG") else {
        return;
    };
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path);
    let _ = file.and_then(|mut file| writeln!(file, "{line}"));
}

/// True when a notification would appear on the screen now: the user allows DeskPilot's, and no
/// game, presentation or quiet time holds them back. False when Windows doesn't say.
pub fn can_notify_now(app_id: &str) -> bool {
    let is_allowed = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))
        .and_then(|notifier| notifier.Setting())
        .is_ok_and(|setting| setting == NotificationSetting::Enabled);
    let mut state = 0;
    // SAFETY: a read-only question with a valid output.
    let is_known = unsafe { SHQueryUserNotificationState(&mut state) } >= 0;
    #[cfg(debug_assertions)]
    {
        test_log(&format!("may notify: {is_allowed}; state: {state}"));
        // A new Windows user, as on the test machine, has a quiet first hour.
        if state == QUNS_QUIET_TIME && std::env::var("DESKPILOT_TEST_SPEED").is_ok() {
            return is_allowed;
        }
    }
    is_allowed && is_known && state == QUNS_ACCEPTS_NOTIFICATIONS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> Notification {
        Notification {
            tag: "test",
            title: "Tom & Jerry's <app>".to_string(),
            text: "One \"two\"\nthree".to_string(),
            button: ("See updates".to_string(), "see"),
            later: "Later".to_string(),
            later_answer: None,
        }
    }

    #[test]
    fn names_of_apps_cannot_change_the_notification() {
        let xml = to_xml(&example());
        assert!(xml.contains("<text>Tom &amp; Jerry&apos;s &lt;app&gt;</text>"));
        assert!(xml.contains("<text>One &quot;two&quot;three</text>"));
    }

    #[test]
    fn the_second_button_can_answer_too() {
        assert!(to_xml(&example()).contains(r#"arguments="dismiss" activationType="system""#));
        let asks = Notification {
            later_answer: Some("keep"),
            ..example()
        };
        assert!(to_xml(&asks).contains(r#"arguments="keep" activationType="foreground""#));
    }

    #[test]
    fn windows_accepts_the_notification() {
        let toast = build(&example()).unwrap();
        assert_eq!(toast.Tag().unwrap().to_string(), "test");
        let text = toast.Content().unwrap().InnerText().unwrap();
        assert!(text.to_string().contains("Tom & Jerry's <app>"));
    }
}
