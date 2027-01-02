//! Decides when an app that nobody uses is closed. No Windows dependencies.
//!
//! Only time while the PC is awake counts. The user is always told ten minutes before, and an app
//! that is used or busy again in the meantime stays open.

use std::collections::HashMap;

/// The choices in Settings.
pub const HOURS: [u8; 3] = [2, 4, 8];
pub const DEFAULT_HOURS: u8 = 4;
pub const WARN_BEFORE_SECONDS: u64 = 10 * 60;

/// An app with a window on the screen or in the taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenApp {
    pub id: String,
    pub name: String,
    /// In front, busy, or not clear. All three keep it open.
    pub is_in_use: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppName {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    Nothing,
    /// Tell the user about these. The number belongs to this warning.
    Warn(u32, Vec<AppName>),
    Close(Vec<AppName>),
}

struct Warning {
    number: u32,
    apps: Vec<AppName>,
    at: u64,
}

#[derive(Default)]
pub struct AutoClose {
    /// Seconds the PC was awake since this was switched on.
    clock: u64,
    /// When each open app was last used, on that clock.
    last_used: HashMap<String, u64>,
    warning: Option<Warning>,
    warnings: u32,
}

impl AutoClose {
    /// The user is in this app.
    pub fn touch(&mut self, id: &str) {
        self.last_used.insert(id.to_string(), self.clock);
        if let Some(warning) = &mut self.warning {
            warning.apps.retain(|a| a.id != id);
        }
    }

    /// Called about once a minute with every open app.
    pub fn look(&mut self, seconds: u64, open: &[OpenApp], hours: u8, can_warn: bool) -> Step {
        self.clock += seconds;
        self.last_used
            .retain(|id, _| open.iter().any(|a| a.id == *id));
        for app in open {
            if app.is_in_use {
                self.touch(&app.id);
            } else {
                // Seen for the first time: its time starts now.
                self.last_used.entry(app.id.clone()).or_insert(self.clock);
            }
        }
        if let Some(mut warning) = self.warning.take() {
            warning.apps.retain(|a| open.iter().any(|o| o.id == a.id));
            if warning.apps.is_empty() {
                return Step::Nothing;
            }
            if self.clock - warning.at >= WARN_BEFORE_SECONDS {
                return Step::Close(self.finish(warning));
            }
            self.warning = Some(warning);
            return Step::Nothing;
        }
        let wait = u64::from(hours) * 60 * 60 - WARN_BEFORE_SECONDS;
        let due: Vec<AppName> = open
            .iter()
            .filter(|a| {
                self.last_used
                    .get(&a.id)
                    .is_some_and(|used| self.clock - used >= wait)
            })
            .map(|a| AppName {
                id: a.id.clone(),
                name: a.name.clone(),
            })
            .collect();
        if due.is_empty() || !can_warn {
            return Step::Nothing;
        }
        self.warnings = self.warnings.wrapping_add(1);
        self.warning = Some(Warning {
            number: self.warnings,
            apps: due.clone(),
            at: self.clock,
        });
        Step::Warn(self.warnings, due)
    }

    /// The user was told about an app that is still to be closed.
    pub fn is_warning(&self) -> bool {
        self.warning.as_ref().is_some_and(|w| !w.apps.is_empty())
    }

    /// "Close now". Empty when that warning is over.
    pub fn close_now(&mut self, number: u32) -> Vec<AppName> {
        self.take(number)
            .map(|warning| self.finish(warning))
            .unwrap_or_default()
    }

    /// "Keep it open": its time starts again.
    pub fn keep(&mut self, number: u32) {
        if let Some(warning) = self.take(number) {
            self.finish(warning);
        }
    }

    /// The warning could not be shown, so nothing may be closed because of it.
    pub fn take_back(&mut self, number: u32) {
        self.take(number);
    }

    fn take(&mut self, number: u32) -> Option<Warning> {
        self.warning.take_if(|w| w.number == number)
    }

    /// An app that stays open, for example because it asks to save, is not asked again at once.
    fn finish(&mut self, warning: Warning) -> Vec<AppName> {
        for app in &warning.apps {
            self.last_used.insert(app.id.clone(), self.clock);
        }
        warning.apps
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: u64 = 60;
    const HOUR: u64 = 60 * MINUTE;

    fn app(id: &str, is_in_use: bool) -> OpenApp {
        OpenApp {
            id: id.to_string(),
            name: id.to_uppercase(),
            is_in_use,
        }
    }

    fn name(id: &str) -> AppName {
        AppName {
            id: id.to_string(),
            name: id.to_uppercase(),
        }
    }

    /// An app that has not been used for just under four hours.
    fn nearly_due() -> AutoClose {
        let mut auto = AutoClose::default();
        auto.look(MINUTE, &[app("a", false)], 4, true);
        auto.look(3 * HOUR + 49 * MINUTE, &[app("a", false)], 4, true);
        auto
    }

    #[test]
    fn warns_ten_minutes_before_and_then_closes() {
        let mut auto = nearly_due();
        let open = [app("a", false)];
        assert_eq!(
            auto.look(MINUTE, &open, 4, true),
            Step::Warn(1, vec![name("a")])
        );
        assert_eq!(auto.look(9 * MINUTE, &open, 4, true), Step::Nothing);
        assert!(auto.is_warning());
        assert_eq!(
            auto.look(MINUTE, &open, 4, true),
            Step::Close(vec![name("a")])
        );
        assert!(!auto.is_warning());
        // It asked to save and is still there: not again for hours.
        assert_eq!(auto.look(HOUR, &open, 4, true), Step::Nothing);
    }

    #[test]
    fn a_long_download_is_never_closed() {
        let mut auto = AutoClose::default();
        for _ in 0..20 * 60 {
            let step = auto.look(MINUTE, &[app("game", true)], 2, true);
            assert_eq!(step, Step::Nothing);
        }
        // When it is done, the time starts.
        assert_eq!(
            auto.look(HOUR, &[app("game", false)], 2, true),
            Step::Nothing
        );
    }

    #[test]
    fn using_it_or_new_work_after_the_warning_keeps_it_open() {
        let open = [app("a", false)];
        let mut auto = nearly_due();
        auto.look(MINUTE, &open, 4, true);
        auto.touch("a");
        assert!(!auto.is_warning());
        assert_eq!(auto.look(HOUR, &open, 4, true), Step::Nothing);

        let mut auto = nearly_due();
        auto.look(MINUTE, &open, 4, true);
        auto.look(MINUTE, &[app("a", true)], 4, true);
        assert_eq!(auto.look(HOUR, &open, 4, true), Step::Nothing);
    }

    #[test]
    fn closes_nothing_the_user_was_not_told_about() {
        let open = [app("a", false)];
        let mut auto = nearly_due();
        for _ in 0..60 {
            assert_eq!(auto.look(MINUTE, &open, 4, false), Step::Nothing);
        }
        assert!(matches!(
            auto.look(MINUTE, &open, 4, true),
            Step::Warn(1, _)
        ));
        auto.take_back(1);
        assert!(matches!(
            auto.look(MINUTE, &open, 4, true),
            Step::Warn(2, _)
        ));
    }

    #[test]
    fn the_buttons_answer_only_their_own_warning() {
        let open = [app("a", false)];
        let mut auto = nearly_due();
        auto.look(MINUTE, &open, 4, true);
        assert!(auto.close_now(7).is_empty());
        auto.keep(1);
        assert!(auto.close_now(1).is_empty());
        assert_eq!(auto.look(3 * HOUR, &open, 4, true), Step::Nothing);

        let mut auto = nearly_due();
        auto.look(MINUTE, &open, 4, true);
        assert_eq!(auto.close_now(1), [name("a")]);
    }

    #[test]
    fn an_app_that_was_closed_starts_again_when_it_is_opened() {
        let mut auto = nearly_due();
        auto.look(MINUTE, &[], 4, true);
        assert_eq!(
            auto.look(MINUTE, &[app("a", false)], 4, true),
            Step::Nothing
        );
    }
}
