//! Clock times that keep their hour when the clocks change.

use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows_sys::Win32::System::SystemInformation::GetLocalTime;
use windows_sys::Win32::System::Time::{
    FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
    TzSpecificLocalTimeToSystemTime,
};

/// 100-nanosecond steps between 1601, where Windows starts counting, and 1970.
const EPOCH_TICKS: u64 = 116_444_736_000_000_000;
const TICKS_PER_MS: u64 = 10_000;
const TICKS_PER_DAY: u64 = 24 * 60 * 60 * 1000 * TICKS_PER_MS;

fn ticks_to_system(ticks: u64) -> Option<SYSTEMTIME> {
    let file = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut time = SYSTEMTIME::default();
    // SAFETY: both pointers are to initialized values that live through the call.
    (unsafe { FileTimeToSystemTime(&file, &mut time) } != 0).then_some(time)
}

fn system_to_ticks(time: &SYSTEMTIME) -> Option<u64> {
    let mut file = FILETIME::default();
    // SAFETY: as above.
    (unsafe { SystemTimeToFileTime(time, &mut file) } != 0)
        .then(|| u64::from(file.dwHighDateTime) << 32 | u64::from(file.dwLowDateTime))
}

/// The same clock time `days` later. Falls back to plain 24-hour days.
pub fn add_local_days(unix_ms: u64, days: u16) -> u64 {
    let step = u64::from(days) * TICKS_PER_DAY;
    let add = || {
        let utc = ticks_to_system(
            unix_ms
                .checked_mul(TICKS_PER_MS)?
                .checked_add(EPOCH_TICKS)?,
        )?;
        let mut local = SYSTEMTIME::default();
        // SAFETY: a null time zone means the current one; the times are initialized values.
        if unsafe { SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) } == 0 {
            return None;
        }
        let later = ticks_to_system(system_to_ticks(&local)?.checked_add(step)?)?;
        let mut utc = SYSTEMTIME::default();
        // SAFETY: as above.
        if unsafe { TzSpecificLocalTimeToSystemTime(std::ptr::null(), &later, &mut utc) } == 0 {
            return None;
        }
        Some((system_to_ticks(&utc)?.checked_sub(EPOCH_TICKS)?) / TICKS_PER_MS)
    };
    add().unwrap_or(unix_ms + step / TICKS_PER_MS)
}

/// Days since 1970 on the user's clock, so a day changes at midnight here.
pub fn local_day() -> u32 {
    let mut now = SYSTEMTIME::default();
    // SAFETY: the pointer is to an initialized value that lives through the call.
    unsafe { GetLocalTime(&mut now) };
    system_to_ticks(&now)
        .and_then(|ticks| ticks.checked_sub(EPOCH_TICKS))
        .map_or(0, |ticks| (ticks / TICKS_PER_DAY) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_week_later_is_seven_days_give_or_take_a_clock_change() {
        const HOUR: u64 = 60 * 60 * 1000;
        let start = 1_798_650_000_000;
        for week in 0..60 {
            let from = start + week * 7 * 24 * HOUR;
            let step = add_local_days(from, 7) - from;
            assert!((7 * 24 * HOUR).abs_diff(step) <= HOUR, "{step}");
        }
        assert_eq!(add_local_days(u64::MAX / 2, 0), u64::MAX / 2);
    }

    #[test]
    fn today_is_within_a_day_of_the_world_clock() {
        let utc = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs() / (24 * 60 * 60);
        assert!(u64::from(local_day()).abs_diff(utc) <= 1);
    }
}
