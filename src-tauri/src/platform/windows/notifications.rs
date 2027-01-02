//! Windows notifications, shown under DeskPilot's name.

use std::sync::{Mutex, PoisonError};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{
    ToastActivatedEventArgs, ToastNotification, ToastNotificationManager,
};
use windows::core::{HSTRING, IInspectable, Interface};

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
    /// Text of the button that only closes the notification.
    pub later: String,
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
    format!(
        concat!(
            r#"<toast launch="{}"><visual><binding template="ToastGeneric">"#,
            "<text>{}</text><text>{}</text></binding></visual><actions>",
            r#"<action content="{}" arguments="{}" activationType="foreground"/>"#,
            r#"<action content="{}" arguments="dismiss" activationType="system"/>"#,
            r#"</actions><audio silent="true"/></toast>"#
        ),
        OPENED,
        escape(&notification.title),
        escape(&notification.text),
        escape(&notification.button.0),
        escape(notification.button.1),
        escape(&notification.later),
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
    show().map_err(|e| format!("{:#010x}", e.code().0))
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
        }
    }

    #[test]
    fn names_of_apps_cannot_change_the_notification() {
        let xml = to_xml(&example());
        assert!(xml.contains("<text>Tom &amp; Jerry&apos;s &lt;app&gt;</text>"));
        assert!(xml.contains("<text>One &quot;two&quot;three</text>"));
    }

    #[test]
    fn windows_accepts_the_notification() {
        let toast = build(&example()).unwrap();
        assert_eq!(toast.Tag().unwrap().to_string(), "test");
        let text = toast.Content().unwrap().InnerText().unwrap();
        assert!(text.to_string().contains("Tom & Jerry's <app>"));
    }
}
