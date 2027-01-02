//! Which apps use the battery, for the last seven days. No Windows dependencies.
//!
//! Windows doesn't tell a normal program how much power an app takes. So each time the charge
//! drops, the drop is divided by how much each app worked the processor since the time before.
//! That is an estimate, and the page says so.

use crate::core::screen_time::ScreenTimeStore;
use std::collections::{HashMap, VecDeque};

pub const BATTERY_USE_FILE_NAME: &str = "battery-use.json";
/// Windows itself and programs that are not in the app list. Has the form of an app's id.
pub const OTHER_ID: &str = "app_00000000000000000000000000000000";
/// A full battery, in the hundredths of a percent that are counted.
const FULL: f64 = 10_000.0;

/// An app that used this much of the battery in half an hour is worth a message.
const ALERT_SECONDS: u64 = 30 * 60;
const ALERT_USED: f64 = 800.0;
/// It must also be at least this share of everything that was used.
const ALERT_SHARE: f64 = 0.5;

/// Hundredths of a percent of the battery per app and day, kept like the screen time.
pub struct BatteryStore(pub ScreenTimeStore);

impl BatteryStore {
    pub fn in_memory() -> Self {
        Self(ScreenTimeStore::in_memory())
    }
}

/// Energy in the battery, in the unit the battery uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Charge {
    pub left: u32,
    pub full: u32,
}

/// An app that drains the battery right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Drain {
    pub application_id: String,
    pub percent: u32,
}

#[derive(Default)]
pub struct BatteryMeter {
    left: Option<u32>,
    /// Processor time per app since the last drop, and of the whole PC.
    work: HashMap<String, u64>,
    total: u64,
    /// Less than what is counted, kept for the next time.
    rest: HashMap<String, f64>,
    /// What each drop of the last half hour was made of, and how long ago it was.
    recent: VecDeque<(u64, HashMap<String, f64>)>,
}

impl BatteryMeter {
    /// The PC is plugged in, or it slept: what happened since the last look is unknown.
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Called about once a minute on battery. Returns what to add to each app.
    pub fn look(
        &mut self,
        seconds: u64,
        charge: Charge,
        work: &HashMap<String, u64>,
        total: u64,
    ) -> Vec<(String, u32)> {
        for (age, _) in &mut self.recent {
            *age += seconds;
        }
        self.recent.retain(|(age, _)| *age < ALERT_SECONDS);
        let Some(before) = self.left else {
            self.left = Some(charge.left);
            return Vec::new();
        };
        for (id, cpu) in work {
            *self.work.entry(id.clone()).or_default() += cpu;
        }
        self.total += total;
        if charge.left >= before || charge.full == 0 {
            self.left = Some(charge.left);
            return Vec::new();
        }
        self.left = Some(charge.left);
        let drop = f64::from(before - charge.left) / f64::from(charge.full) * FULL;
        let work = std::mem::take(&mut self.work);
        let by_apps: u64 = work.values().sum();
        let mut work: Vec<(String, u64)> = work.into_iter().collect();
        // At least one, so a drop without any work belongs to Windows.
        let total = std::mem::take(&mut self.total).max(by_apps).max(1);
        work.push((OTHER_ID.to_string(), total - by_apps));
        let parts: HashMap<String, f64> = work
            .into_iter()
            .map(|(id, cpu)| (id, drop * cpu as f64 / total as f64))
            .collect();
        let mut whole = Vec::new();
        for (id, part) in &parts {
            let rest = self.rest.entry(id.clone()).or_default();
            *rest += part;
            if *rest >= 1.0 {
                whole.push((id.clone(), *rest as u32));
                *rest = rest.fract();
            }
        }
        self.recent.push_back((0, parts));
        whole.sort();
        whole
    }

    /// The app that used most of the battery in the last half hour, if that is a lot.
    pub fn drain(&self) -> Option<Drain> {
        let mut used: HashMap<&str, f64> = HashMap::new();
        for (id, part) in self.recent.iter().flat_map(|(_, parts)| parts) {
            *used.entry(id).or_default() += part;
        }
        let all: f64 = used.values().sum();
        used.into_iter()
            .filter(|(id, _)| *id != OTHER_ID)
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .filter(|(_, part)| *part >= ALERT_USED && *part >= all * ALERT_SHARE)
            .map(|(id, part)| Drain {
                application_id: id.to_string(),
                percent: (part / 100.0).round() as u32,
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::InputGuard;

    fn charge(left: u32) -> Charge {
        Charge { left, full: 50_000 }
    }

    fn work(list: &[(&str, u64)]) -> HashMap<String, u64> {
        list.iter().map(|(id, w)| (id.to_string(), *w)).collect()
    }

    #[test]
    fn divides_a_drop_by_how_much_each_app_worked() {
        let mut meter = BatteryMeter::default();
        assert!(meter.look(60, charge(40_000), &work(&[]), 0).is_empty());
        let used = meter.look(60, charge(39_500), &work(&[("a", 60), ("b", 20)]), 100);
        // 500 of 50,000 is one percent.
        let expected = [("a", 60), (OTHER_ID, 20), ("b", 20)];
        assert_eq!(used, expected.map(|(id, n)| (id.to_string(), n)));
    }

    #[test]
    fn work_before_the_charge_drops_is_not_lost() {
        let mut meter = BatteryMeter::default();
        meter.look(60, charge(40_000), &work(&[]), 0);
        assert!(
            meter
                .look(60, charge(40_000), &work(&[("a", 100)]), 100)
                .is_empty()
        );
        let used = meter.look(60, charge(39_500), &work(&[("b", 100)]), 100);
        assert_eq!(used, [("a".to_string(), 50), ("b".to_string(), 50)]);
    }

    #[test]
    fn small_parts_add_up() {
        let mut meter = BatteryMeter::default();
        let mut left = 40_000;
        meter.look(60, charge(left), &work(&[]), 0);
        let mut sum = 0;
        for _ in 0..40 {
            left -= 10;
            let used = meter.look(60, charge(left), &work(&[("a", 1)]), 4);
            sum += used.iter().filter(|u| u.0 == "a").map(|u| u.1).sum::<u32>();
        }
        // 400 of 50,000 is 80 hundredths of a percent; a quarter of it is 20.
        assert!((19..=20).contains(&sum), "{sum}");
    }

    #[test]
    fn nothing_is_counted_over_sleep_or_charging() {
        let mut meter = BatteryMeter::default();
        meter.look(60, charge(40_000), &work(&[]), 0);
        meter.reset();
        assert!(
            meter
                .look(60, charge(20_000), &work(&[("a", 1)]), 1)
                .is_empty()
        );
        assert!(
            meter
                .look(60, charge(30_000), &work(&[("a", 1)]), 1)
                .is_empty()
        );
    }

    #[test]
    fn reports_only_an_app_that_really_drains() {
        let mut meter = BatteryMeter::default();
        meter.look(60, charge(40_000), &work(&[]), 0);
        meter.look(60, charge(37_000), &work(&[("a", 70)]), 100);
        assert_eq!(meter.drain(), None);
        meter.look(60, charge(34_000), &work(&[("a", 70)]), 100);
        let drain = Drain {
            application_id: "a".to_string(),
            percent: 8,
        };
        assert_eq!(meter.drain(), Some(drain));
        meter.look(ALERT_SECONDS, charge(34_000), &work(&[]), 0);
        assert_eq!(meter.drain(), None);

        let mut meter = BatteryMeter::default();
        meter.look(60, charge(40_000), &work(&[]), 0);
        meter.look(60, charge(20_000), &work(&[("a", 30)]), 100);
        assert_eq!(meter.drain(), None);
    }

    #[test]
    fn the_id_for_everything_else_can_be_stored() {
        assert!(InputGuard::validate_application_id(OTHER_ID).is_ok());
    }
}
