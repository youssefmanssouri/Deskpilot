//! The Windows Settings pages the quick launcher can open.
//!
//! The UI sends a page ID; only the addresses in this list can ever be opened. Labels and search
//! words live in the UI (`src/launcher/settingsPages.ts`).

/// Page ID and the documented `ms-settings:` address it opens.
const PAGES: &[(&str, &str)] = &[
    ("home", "ms-settings:"),
    ("display", "ms-settings:display"),
    ("night-light", "ms-settings:nightlight"),
    ("sound", "ms-settings:sound"),
    ("notifications", "ms-settings:notifications"),
    ("do-not-disturb", "ms-settings:quiethours"),
    ("power", "ms-settings:powersleep"),
    ("storage", "ms-settings:storagesense"),
    ("about", "ms-settings:about"),
    ("bluetooth", "ms-settings:bluetooth"),
    ("printers", "ms-settings:printers"),
    ("mouse", "ms-settings:mousetouchpad"),
    ("keyboard", "ms-settings:easeofaccess-keyboard"),
    ("network", "ms-settings:network-status"),
    ("wifi", "ms-settings:network-wifi"),
    ("vpn", "ms-settings:network-vpn"),
    ("background", "ms-settings:personalization-background"),
    ("colors", "ms-settings:colors"),
    ("lock-screen", "ms-settings:lockscreen"),
    ("taskbar", "ms-settings:taskbar"),
    ("installed-apps", "ms-settings:appsfeatures"),
    ("default-apps", "ms-settings:defaultapps"),
    ("startup-apps", "ms-settings:startupapps"),
    ("accounts", "ms-settings:yourinfo"),
    ("sign-in", "ms-settings:signinoptions"),
    ("date-time", "ms-settings:dateandtime"),
    ("language", "ms-settings:regionlanguage"),
    ("accessibility", "ms-settings:easeofaccess"),
    ("privacy", "ms-settings:privacy"),
    ("windows-update", "ms-settings:windowsupdate"),
];

/// Address of a known page, or `None` for anything else.
pub fn settings_page_uri(id: &str) -> Option<&'static str> {
    PAGES
        .iter()
        .find(|(page, _)| *page == id)
        .map(|(_, uri)| *uri)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_pages_resolve() {
        assert_eq!(
            settings_page_uri("bluetooth"),
            Some("ms-settings:bluetooth")
        );
        for bad in [
            "",
            "Bluetooth",
            "ms-settings:bluetooth",
            "calc.exe",
            "http://example.com",
        ] {
            assert_eq!(settings_page_uri(bad), None);
        }
        assert!(PAGES.iter().all(|(_, uri)| uri.starts_with("ms-settings:")));
    }

    /// The UI's list and this one must name exactly the same pages.
    #[test]
    fn matches_the_list_in_the_ui() {
        let ui = include_str!("../../../src/launcher/settingsPages.ts");
        let mut ui_ids: Vec<&str> = ui
            .split("{ id: '")
            .skip(1)
            .filter_map(|rest| rest.split('\'').next())
            .collect();
        let mut ids: Vec<&str> = PAGES.iter().map(|(id, _)| *id).collect();
        ui_ids.sort_unstable();
        ids.sort_unstable();
        assert_eq!(ui_ids, ids);
    }
}
