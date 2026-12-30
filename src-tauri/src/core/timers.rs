//! Timers of the quick launcher. They live in memory: quitting DeskPilot ends them.
//!
//! End times are clock times, so a timer that ends while the PC sleeps rings when it wakes up.

use crate::core::launch_history::sanitize_display_name;
use crate::error::DomainError;
use serde::Serialize;
use std::sync::{Mutex, MutexGuard, PoisonError};

const MAX_TIMERS: usize = 20;
const MAX_SECONDS: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimerDto {
    pub id: String,
    /// What the timer is for; may be empty.
    pub label: String,
    pub seconds: u64,
    pub ends_at_ms: u64,
    /// The time is up and the user has not answered yet.
    pub rung: bool,
}

#[derive(Default)]
struct State {
    timers: Vec<TimerDto>,
    last_number: u64,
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
            state.last_number += 1;
            let id = format!("timer_{}", state.last_number);
            state.timers.push(TimerDto {
                id,
                label: sanitize_display_name(label).unwrap_or_default(),
                seconds,
                ends_at_ms: now_ms + seconds * 1000,
                rung: false,
            });
        }
        Ok(self.list())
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

    /// Marks the timers whose time is up. True when there is a new one.
    pub fn ring(&self, now_ms: u64) -> bool {
        let mut any = false;
        for timer in &mut self.lock().timers {
            if !timer.rung && timer.ends_at_ms <= now_ms {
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
        store.start(600, "tea", 1_000).unwrap();
        let list = store.start(60, " \n", 1_000).unwrap();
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
            assert!(store.start(seconds, "", 0).is_err());
        }
        for _ in 0..MAX_TIMERS {
            store.start(5, "", 0).unwrap();
        }
        assert!(store.start(5, "", 0).is_err());
    }
}
