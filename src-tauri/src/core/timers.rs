//! Timers of the quick launcher. They live in memory: quitting DeskPilot ends them.
//!
//! End times are clock times, so a timer that ends while the PC sleeps rings when it wakes up.

use crate::core::launch_history::sanitize_display_name;
use crate::error::DomainError;
use serde::Serialize;
use std::sync::{Mutex, MutexGuard, PoisonError};

const MAX_TIMERS: usize = 20;
const MAX_SECONDS: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TimerKind {
    Timer,
    /// Time to work on one thing. One at a time.
    Focus,
    /// A saved reminder whose time has come.
    Reminder,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimerDto {
    pub id: String,
    pub kind: TimerKind,
    /// What the timer is for; may be empty.
    pub label: String,
    pub seconds: u64,
    pub ends_at_ms: u64,
    /// The time is up and the user has not answered yet.
    pub rung: bool,
    /// Milliseconds left while it is paused.
    pub paused_ms: Option<u64>,
}

#[derive(Default)]
struct State {
    timers: Vec<TimerDto>,
    last_number: u64,
}

impl State {
    fn next_id(&mut self) -> String {
        self.last_number += 1;
        format!("timer_{}", self.last_number)
    }
}

#[derive(Default)]
pub struct TimerStore(Mutex<State>);

impl TimerStore {
    /// All timers, the next one to ring first.
    pub fn list(&self) -> Vec<TimerDto> {
        let mut timers = self.lock().timers.clone();
        timers.sort_by_key(|t| t.ends_at_ms);
        timers
    }

    pub fn start(
        &self,
        kind: TimerKind,
        seconds: u64,
        label: &str,
        now_ms: u64,
    ) -> Result<Vec<TimerDto>, DomainError> {
        if !(1..=MAX_SECONDS).contains(&seconds) {
            return Err(DomainError::InvalidInput(
                "A timer can run for up to 24 hours.".to_string(),
            ));
        }
        {
            let mut state = self.lock();
            if state.timers.len() >= MAX_TIMERS {
                return Err(DomainError::InvalidInput(
                    "Too many timers are running. Stop one first.".to_string(),
                ));
            }
            if kind == TimerKind::Focus {
                state.timers.retain(|t| t.kind != TimerKind::Focus);
            }
            let id = state.next_id();
            state.timers.push(TimerDto {
                id,
                kind,
                label: sanitize_display_name(label).unwrap_or_default(),
                seconds,
                ends_at_ms: now_ms + seconds * 1000,
                rung: false,
                paused_ms: None,
            });
        }
        Ok(self.list())
    }

    /// Shows a reminder whose time has come, next to the timers that rang.
    pub fn show_reminder(&self, text: &str, now_ms: u64) {
        let mut state = self.lock();
        let id = state.next_id();
        state.timers.push(TimerDto {
            id,
            kind: TimerKind::Reminder,
            label: sanitize_display_name(text).unwrap_or_default(),
            seconds: 0,
            ends_at_ms: now_ms,
            rung: true,
            paused_ms: None,
        });
    }

    /// Stops a running timer, or closes one that rang.
    pub fn remove(&self, id: &str) -> Vec<TimerDto> {
        self.lock().timers.retain(|t| t.id != id);
        self.list()
    }

    /// Lets a timer that rang run again for `seconds`.
    pub fn extend(
        &self,
        id: &str,
        seconds: u64,
        now_ms: u64,
    ) -> Result<Vec<TimerDto>, DomainError> {
        let mut state = self.lock();
        let timer = state
            .timers
            .iter_mut()
            .find(|t| t.id == id && t.rung)
            .ok_or_else(|| DomainError::NotFound("This timer has ended.".to_string()))?;
        timer.rung = false;
        timer.seconds = seconds;
        timer.ends_at_ms = now_ms + seconds * 1000;
        drop(state);
        Ok(self.list())
    }

    /// Pauses a running timer, or lets a paused one go on.
    pub fn pause(&self, id: &str, paused: bool, now_ms: u64) -> Vec<TimerDto> {
        for timer in &mut self.lock().timers {
            if timer.id != id || timer.rung {
                continue;
            }
            match timer.paused_ms {
                None if paused => timer.paused_ms = Some(timer.ends_at_ms.saturating_sub(now_ms)),
                Some(left) if !paused => {
                    timer.paused_ms = None;
                    timer.ends_at_ms = now_ms + left;
                }
                _ => {}
            }
        }
        self.list()
    }

    /// Whether a timer is still counting down.
    pub fn is_running(&self) -> bool {
        let state = self.lock();
        state
            .timers
            .iter()
            .any(|t| !t.rung && t.paused_ms.is_none())
    }

    /// Marks the timers whose time is up. True when there is a new one.
    pub fn ring(&self, now_ms: u64) -> bool {
        let mut any = false;
        for timer in &mut self.lock().timers {
            if !timer.rung && timer.paused_ms.is_none() && timer.ends_at_ms <= now_ms {
                timer.rung = true;
                any = true;
            }
        }
        any
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_timer_rings_once_and_can_run_again() {
        let store = TimerStore::default();
        store.start(TimerKind::Timer, 600, "tea", 1_000).unwrap();
        let list = store.start(TimerKind::Timer, 60, " \n", 1_000).unwrap();
        assert_eq!(
            (list[0].seconds, list[0].label.as_str(), list[1].seconds),
            (60, "", 600)
        );
        assert!(!store.ring(60_999));
        assert!(store.ring(61_000));
        assert!(!store.ring(61_500));
        let id = store.list()[0].id.clone();
        assert!(store.list()[0].rung);
        let list = store.extend(&id, 300, 70_000).unwrap();
        assert_eq!((list[0].ends_at_ms, list[0].rung), (370_000, false));
        assert!(store.extend(&id, 300, 70_000).is_err());
        assert_eq!(store.remove(&id).len(), 1);
        // Asleep for a day: the other one rings late instead of never.
        assert!(store.ring(100_000_000));
    }

    #[test]
    fn impossible_timers_are_refused() {
        let store = TimerStore::default();
        for seconds in [0, MAX_SECONDS + 1, u64::MAX] {
            assert!(store.start(TimerKind::Timer, seconds, "", 0).is_err());
        }
        for _ in 0..MAX_TIMERS {
            store.start(TimerKind::Timer, 5, "", 0).unwrap();
        }
        assert!(store.start(TimerKind::Timer, 5, "", 0).is_err());
    }

    #[test]
    fn one_focus_at_a_time_and_reminders_show_as_rung() {
        let timers = TimerStore::default();
        timers.start(TimerKind::Timer, 60, "tea", 0).unwrap();
        timers.start(TimerKind::Focus, 600, "report", 0).unwrap();
        let list = timers.start(TimerKind::Focus, 1500, "mail", 0).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].label, "mail");
        timers.show_reminder("call mum", 5);
        let rung: Vec<_> = timers.list().into_iter().filter(|t| t.rung).collect();
        assert_eq!(rung.len(), 1);
        assert_eq!(rung[0].kind, TimerKind::Reminder);
        let focus = list[1].id.clone();
        timers.pause(&focus, true, 500_000);
        timers.ring(9_000_000);
        assert!(timers.list().iter().any(|t| t.id == focus && !t.rung));
        assert!(!timers.is_running());
        let list = timers.pause(&focus, false, 9_000_000);
        let resumed = list.iter().find(|t| t.id == focus).unwrap();
        assert_eq!(resumed.ends_at_ms, 10_000_000);
        // "5 more minutes" works for a reminder too.
        assert!(timers.extend(&rung[0].id, 300, 10).is_ok());
    }
}
