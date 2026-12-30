//! Moving the window the user was in, when they choose a layout in the quick launcher.

use super::app_windows::{list_open_windows, switch_to_window};
use crate::core::window_layout::{Area, WindowLayout, centered, move_to_screen, place_on_screen};
use crate::error::DomainError;
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITORINFO,
    MonitorFromWindow,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GWL_STYLE, GetWindowLongW, GetWindowRect, HWND_NOTOPMOST, HWND_TOPMOST,
    IsHungAppWindow, IsIconic, IsZoomed, SW_MAXIMIZE, SW_RESTORE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos, ShowWindow, WS_EX_TOPMOST,
    WS_THICKFRAME,
};
use windows_sys::core::BOOL;

fn failed() -> DomainError {
    DomainError::OperationFailed(
        "Windows didn't let DeskPilot move this window. It may belong to an app that runs as administrator."
            .to_string(),
    )
}

/// Whether the window stays above the others.
pub fn is_on_top(handle: usize) -> bool {
    // SAFETY: a plain query; a window that closed meanwhile only answers 0.
    let style = unsafe { GetWindowLongW(handle as HWND, GWL_EXSTYLE) };
    style as u32 & WS_EX_TOPMOST != 0
}

/// The window, if it is still open and its program answers.
fn answering_window(handle: usize, process_id: u32) -> Result<HWND, DomainError> {
    let exists = list_open_windows()
        .iter()
        .any(|w| w.handle == handle && w.process_id == process_id);
    if !exists {
        return Err(DomainError::NotFound(
            "This window has been closed.".to_string(),
        ));
    }
    let hwnd = handle as HWND;
    // SAFETY: a plain query. The calls that follow would wait for a program that hangs.
    if unsafe { IsHungAppWindow(hwnd) } != 0 {
        return Err(DomainError::Unavailable(
            "This app is not responding.".to_string(),
        ));
    }
    Ok(hwnd)
}

/// Keeps a window above the others, or stops doing so.
pub fn set_on_top(handle: usize, process_id: u32, on_top: bool) -> Result<(), DomainError> {
    let hwnd = answering_window(handle, process_id)?;
    let place = if on_top { HWND_TOPMOST } else { HWND_NOTOPMOST };
    // SAFETY: changes only the order of a window that exists; it is not moved or resized.
    unsafe { SetWindowPos(hwnd, place, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE) };
    if is_on_top(handle) != on_top {
        return Err(DomainError::OperationFailed(
            "Windows didn't let DeskPilot change this window. It may belong to an app that runs as administrator."
                .to_string(),
        ));
    }
    switch_to_window(handle, process_id);
    Ok(())
}

/// Moves a window. The handle and process ID are matched against the open windows first.
pub fn move_window(
    handle: usize,
    process_id: u32,
    layout: WindowLayout,
) -> Result<(), DomainError> {
    let hwnd = answering_window(handle, process_id)?;
    place(hwnd, layout)?;
    switch_to_window(handle, process_id);
    Ok(())
}

fn place(hwnd: HWND, layout: WindowLayout) -> Result<(), DomainError> {
    // SAFETY: plain window-manager queries and requests; a window that closes meanwhile only
    // makes them fail.
    unsafe {
        if layout == WindowLayout::Full {
            ShowWindow(hwnd, SW_MAXIMIZE);
            return if IsZoomed(hwnd) != 0 {
                Ok(())
            } else {
                Err(failed())
            };
        }
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let screen = usable_area(monitor).ok_or_else(failed)?;
        let next = if layout == WindowLayout::NextScreen {
            Some(next_screen(monitor)?)
        } else {
            None
        };
        let was_full = IsZoomed(hwnd) != 0;
        if was_full || IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        let resizable = GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_THICKFRAME != 0;
        // Twice: a screen with another scale makes the program change its own size once.
        for _ in 0..2 {
            let now = visible_area(hwnd).ok_or_else(failed)?;
            let target = match next {
                Some(other) => move_to_screen(screen, other, now),
                None => place_on_screen(layout, screen, now).ok_or_else(failed)?,
            };
            let target = if resizable {
                target
            } else {
                centered(target, now.width, now.height)
            };
            if !set_visible_area(hwnd, target) {
                return Err(failed());
            }
            if next.is_some() {
                break;
            }
        }
        if was_full && next.is_some() {
            ShowWindow(hwnd, SW_MAXIMIZE);
        }
    }
    Ok(())
}

fn to_area(rect: &RECT) -> Area {
    Area {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    }
}

/// The screen without the taskbar.
fn usable_area(monitor: HMONITOR) -> Option<Area> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: `info` has its size set.
    (unsafe { GetMonitorInfoW(monitor, &mut info) } != 0).then(|| to_area(&info.rcWork))
}

/// The screen after `current`, from left to right and then back to the first.
fn next_screen(current: HMONITOR) -> Result<Area, DomainError> {
    unsafe extern "system" fn collect(
        monitor: HMONITOR,
        _: HDC,
        _: *mut RECT,
        out: LPARAM,
    ) -> BOOL {
        // SAFETY: `out` is the vector below, which outlives the call and is only used here.
        unsafe { (*(out as *mut Vec<HMONITOR>)).push(monitor) };
        1
    }
    let mut monitors: Vec<HMONITOR> = Vec::new();
    // SAFETY: the callback matches MONITORENUMPROC and `monitors` lives until the call returns.
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(collect),
            &raw mut monitors as LPARAM,
        );
    }
    let mut screens: Vec<(bool, Area)> = monitors
        .into_iter()
        .filter_map(|m| Some((m == current, usable_area(m)?)))
        .collect();
    if screens.len() < 2 {
        return Err(DomainError::Unavailable(
            "There is only one screen.".to_string(),
        ));
    }
    screens.sort_by_key(|(_, area)| (area.x, area.y));
    let index = screens.iter().position(|(is_current, _)| *is_current);
    Ok(screens[(index.unwrap_or(0) + 1) % screens.len()].1)
}

fn full_rect(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    // SAFETY: `rect` is a valid structure to fill.
    (unsafe { GetWindowRect(hwnd, &mut rect) } != 0).then_some(rect)
}

/// What the user sees. Windows adds invisible borders around it, for resizing.
fn visible_rect(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    // SAFETY: `rect` is a valid buffer of the given size.
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&raw mut rect).cast(),
            size_of::<RECT>() as u32,
        )
    };
    if read == 0 {
        Some(rect)
    } else {
        full_rect(hwnd)
    }
}

fn visible_area(hwnd: HWND) -> Option<Area> {
    visible_rect(hwnd).map(|rect| to_area(&rect))
}

/// Moves the window so that its visible part fills `area`.
fn set_visible_area(hwnd: HWND, area: Area) -> bool {
    let (Some(full), Some(seen)) = (full_rect(hwnd), visible_rect(hwnd)) else {
        return false;
    };
    let (left, top) = (seen.left - full.left, seen.top - full.top);
    let (right, bottom) = (full.right - seen.right, full.bottom - seen.bottom);
    // SAFETY: a plain request.
    unsafe {
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            area.x - left,
            area.y - top,
            area.width + left + right,
            area.height + top + bottom,
            SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE,
        ) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_that_is_gone_is_not_moved() {
        assert!(matches!(
            move_window(0, 0, WindowLayout::Left),
            Err(DomainError::NotFound(_))
        ));
    }
}
