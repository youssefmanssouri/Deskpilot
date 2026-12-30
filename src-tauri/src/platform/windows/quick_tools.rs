//! Sound volume, screen brightness, battery, network address and the timer sound.

use super::com::on_com_thread;
use crate::error::DomainError;
use std::net::UdpSocket;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows_sys::Win32::Devices::Display::{
    DISPLAY_BRIGHTNESS, DISPLAYPOLICY_AC, DISPLAYPOLICY_DC, DestroyPhysicalMonitors,
    GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR, GetPhysicalMonitorsFromHMONITOR,
    IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS, IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS, PHYSICAL_MONITOR,
    SetMonitorBrightness,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, HWND, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromWindow};
use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::IO::DeviceIoControl;
use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows_sys::core::w;

/// Runs `f` with the volume control of the speakers in use.
fn with_volume<T: Send + 'static>(
    f: impl FnOnce(&IAudioEndpointVolume) -> windows::core::Result<T> + Send + 'static,
) -> Option<T> {
    on_com_thread("deskpilot-volume", move || {
        // SAFETY: documented COM calls on a thread with COM initialized; the interfaces are
        // released when they go out of scope.
        unsafe {
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .and_then(|devices| devices.GetDefaultAudioEndpoint(eRender, eConsole))
                .and_then(|speakers| speakers.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None))
                .and_then(|volume| f(&volume))
                .map_err(|e| format!("{:#010x}", e.code().0))
        }
    })
    .ok()
}

/// Volume in percent, or `None` when the PC has no speakers.
pub fn volume() -> Option<u8> {
    // SAFETY: a plain query on a valid interface.
    let level = with_volume(|volume| unsafe { volume.GetMasterVolumeLevelScalar() })?;
    Some((level * 100.0).round().clamp(0.0, 100.0) as u8)
}

/// Sets the volume. Choosing a volume also ends "mute", or nothing would be heard.
pub fn set_volume(percent: u8) -> Result<(), DomainError> {
    let level = f32::from(percent.min(100)) / 100.0;
    // SAFETY: plain requests on a valid interface; no event context is needed.
    with_volume(move |volume| unsafe {
        volume.SetMasterVolumeLevelScalar(level, std::ptr::null())?;
        if level > 0.0 {
            volume.SetMute(false, std::ptr::null())?;
        }
        Ok(())
    })
    .ok_or_else(|| DomainError::Unavailable("No speakers were found.".to_string()))
}

/// The built-in screen of a laptop, closed when dropped.
struct BuiltInScreen(HANDLE);

impl BuiltInScreen {
    fn open() -> Option<Self> {
        // SAFETY: a fixed device name; the handle is checked and closed once on drop.
        let handle = unsafe {
            CreateFileW(
                w!(r"\\.\LCD"),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            )
        };
        (handle != INVALID_HANDLE_VALUE).then_some(Self(handle))
    }

    fn brightness(&self) -> Option<u8> {
        let mut value = DISPLAY_BRIGHTNESS::default();
        let mut size = 0u32;
        // SAFETY: `value` is a valid output buffer of the given size.
        let ok = unsafe {
            DeviceIoControl(
                self.0,
                IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS,
                std::ptr::null(),
                0,
                (&raw mut value).cast(),
                size_of::<DISPLAY_BRIGHTNESS>() as u32,
                &mut size,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 || size as usize != size_of::<DISPLAY_BRIGHTNESS>() {
            return None;
        }
        let on_battery = u32::from(value.ucDisplayPolicy) == DISPLAYPOLICY_DC;
        let percent = if on_battery {
            value.ucDCBrightness
        } else {
            value.ucACBrightness
        };
        (percent <= 100).then_some(percent)
    }

    fn set_brightness(&self, percent: u8) -> bool {
        let value = DISPLAY_BRIGHTNESS {
            ucDisplayPolicy: (DISPLAYPOLICY_AC | DISPLAYPOLICY_DC) as u8,
            ucACBrightness: percent,
            ucDCBrightness: percent,
        };
        let mut size = 0u32;
        // SAFETY: `value` is a valid input buffer of the given size.
        unsafe {
            DeviceIoControl(
                self.0,
                IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS,
                (&raw const value).cast(),
                size_of::<DISPLAY_BRIGHTNESS>() as u32,
                std::ptr::null_mut(),
                0,
                &mut size,
                std::ptr::null_mut(),
            ) != 0
        }
    }
}

impl Drop for BuiltInScreen {
    fn drop(&mut self) {
        // SAFETY: the handle was opened by `open` and is closed only here.
        unsafe { CloseHandle(self.0) };
    }
}

/// Runs `f` for each external monitor behind the screen that shows `window`.
fn with_monitors<T>(window: usize, f: impl FnMut(HANDLE) -> Option<T>) -> Vec<T> {
    // SAFETY: the array has room for `count` monitors, which are released once after use.
    unsafe {
        let screen = MonitorFromWindow(window as HWND, MONITOR_DEFAULTTONEAREST);
        let mut count = 0u32;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(screen, &mut count) == 0 || count == 0 {
            return Vec::new();
        }
        let mut monitors = vec![std::mem::zeroed::<PHYSICAL_MONITOR>(); count as usize];
        if GetPhysicalMonitorsFromHMONITOR(screen, count, monitors.as_mut_ptr()) == 0 {
            return Vec::new();
        }
        let results = monitors
            .iter()
            .map(|m| m.hPhysicalMonitor)
            .filter_map(f)
            .collect();
        DestroyPhysicalMonitors(count, monitors.as_ptr());
        results
    }
}

/// Lowest, current and highest brightness an external monitor reports.
fn monitor_range(monitor: HANDLE) -> Option<(u32, u32, u32)> {
    let (mut low, mut now, mut high) = (0, 0, 0);
    // SAFETY: `monitor` is open and the three numbers are valid outputs.
    let ok = unsafe { GetMonitorBrightness(monitor, &mut low, &mut now, &mut high) } != 0;
    (ok && low < high && (low..=high).contains(&now)).then_some((low, now, high))
}

fn to_percent((low, now, high): (u32, u32, u32)) -> u8 {
    let percent = u64::from(now - low) * 100 / u64::from(high - low);
    u8::try_from(percent).unwrap_or(100)
}

fn from_percent(percent: u8, low: u32, high: u32) -> u32 {
    let step = u64::from(high - low) * u64::from(percent.min(100)) / 100;
    low + u32::try_from(step).unwrap_or(0)
}

/// Brightness of the screen that shows `window`, or `None` when it can't be read.
pub fn brightness(window: usize) -> Option<u8> {
    BuiltInScreen::open()
        .and_then(|screen| screen.brightness())
        .or_else(|| {
            with_monitors(window, monitor_range)
                .first()
                .map(|r| to_percent(*r))
        })
}

pub fn set_brightness(window: usize, percent: u8) -> Result<(), DomainError> {
    let percent = percent.min(100);
    let built_in = BuiltInScreen::open()
        .is_some_and(|screen| screen.brightness().is_some() && screen.set_brightness(percent));
    let changed = built_in
        || !with_monitors(window, |monitor| {
            let (low, _, high) = monitor_range(monitor)?;
            // SAFETY: `monitor` is open and the value is in its own range.
            let ok = unsafe { SetMonitorBrightness(monitor, from_percent(percent, low, high)) };
            (ok != 0).then_some(())
        })
        .is_empty();
    if changed {
        Ok(())
    } else {
        Err(DomainError::Unavailable(
            "The brightness of this screen can't be changed from Windows.".to_string(),
        ))
    }
}

/// Battery charge in percent, whether it is charging, and the minutes left if Windows knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Battery {
    pub percent: u8,
    pub plugged_in: bool,
    pub minutes_left: Option<u32>,
}

/// `None` on a PC without a battery.
pub fn battery() -> Option<Battery> {
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: `status` is a valid structure to fill.
    if unsafe { GetSystemPowerStatus(&mut status) } == 0 {
        return None;
    }
    describe_battery(&status)
}

fn describe_battery(status: &SYSTEM_POWER_STATUS) -> Option<Battery> {
    const NO_BATTERY: u8 = 128;
    const UNKNOWN: u32 = u32::MAX;
    // 255 means unknown in both fields.
    if status.BatteryLifePercent > 100 || status.BatteryFlag & NO_BATTERY != 0 {
        return None;
    }
    let plugged_in = status.ACLineStatus == 1;
    Some(Battery {
        percent: status.BatteryLifePercent,
        plugged_in,
        minutes_left: (!plugged_in && status.BatteryLifeTime != UNKNOWN)
            .then_some(status.BatteryLifeTime / 60),
    })
}

/// This PC's address on the network it is connected to.
pub fn network_address() -> Option<String> {
    // Nothing is sent: "connecting" a UDP socket only makes Windows choose the connection it
    // would use. The address is reserved for documentation and belongs to nobody.
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then(|| ip.to_string())
}

/// Plays the sound Windows uses for notifications.
pub fn play_notification_sound() {
    // SAFETY: a fixed name from Windows' own sound list, played in the background.
    unsafe {
        PlaySoundW(
            w!("SystemNotification"),
            std::ptr::null_mut(),
            SND_ALIAS | SND_ASYNC,
        )
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_and_monitor_values_agree() {
        assert_eq!(to_percent((0, 30, 60)), 50);
        assert_eq!(from_percent(50, 20, 120), 70);
        assert_eq!(from_percent(200, 0, 80), 80);
        assert_eq!(from_percent(0, 10, 80), 10);
    }

    #[test]
    fn a_battery_is_reported_only_when_there_is_one() {
        let status = |line, flag, percent, seconds| SYSTEM_POWER_STATUS {
            ACLineStatus: line,
            BatteryFlag: flag,
            BatteryLifePercent: percent,
            BatteryLifeTime: seconds,
            ..Default::default()
        };
        assert_eq!(describe_battery(&status(1, 128, 255, u32::MAX)), None);
        assert_eq!(describe_battery(&status(1, 255, 255, u32::MAX)), None);
        let battery = describe_battery(&status(0, 1, 82, 14_400)).unwrap();
        assert_eq!((battery.percent, battery.minutes_left), (82, Some(240)));
        let charging = describe_battery(&status(1, 8, 40, u32::MAX)).unwrap();
        assert_eq!((charging.plugged_in, charging.minutes_left), (true, None));
    }

    #[test]
    fn questions_about_this_pc_never_fail() {
        let _ = (volume(), brightness(0), battery());
        if let Some(address) = network_address() {
            assert!(address.parse::<std::net::Ipv4Addr>().is_ok());
        }
    }
}
