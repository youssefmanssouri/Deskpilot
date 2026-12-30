//! Where a window goes for each layout of the quick launcher. Pure geometry, no Windows calls.
//! The UI sends a layout ID; its labels and words live in `src/launcher/windowLayouts.ts`.

use crate::error::DomainError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowLayout {
    Left,
    Right,
    Top,
    Bottom,
    Center,
    Full,
    LeftThird,
    RightThird,
    NextScreen,
}

const LAYOUTS: &[(&str, WindowLayout)] = &[
    ("left", WindowLayout::Left),
    ("right", WindowLayout::Right),
    ("top", WindowLayout::Top),
    ("bottom", WindowLayout::Bottom),
    ("center", WindowLayout::Center),
    ("full", WindowLayout::Full),
    ("left-third", WindowLayout::LeftThird),
    ("right-third", WindowLayout::RightThird),
    ("next-screen", WindowLayout::NextScreen),
];

pub fn resolve_layout(id: &str) -> Result<WindowLayout, DomainError> {
    LAYOUTS
        .iter()
        .find(|(known, _)| *known == id)
        .map(|(_, layout)| *layout)
        .ok_or_else(|| DomainError::InvalidInput("Unknown window layout.".to_string()))
}

/// A rectangle in screen pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// The new place of a window that is now at `window`, on a screen whose usable part is `screen`.
/// `None` for the layouts that are not a place on this screen.
pub fn place_on_screen(layout: WindowLayout, screen: Area, window: Area) -> Option<Area> {
    let Area {
        x,
        y,
        width: w,
        height: h,
    } = screen;
    let area = |x, y, width, height| Area {
        x,
        y,
        width,
        height,
    };
    Some(match layout {
        WindowLayout::Left => area(x, y, w / 2, h),
        WindowLayout::Right => area(x + w / 2, y, w - w / 2, h),
        WindowLayout::Top => area(x, y, w, h / 2),
        WindowLayout::Bottom => area(x, y + h / 2, w, h - h / 2),
        WindowLayout::LeftThird => area(x, y, w / 3, h),
        WindowLayout::RightThird => area(x + w - w / 3, y, w / 3, h),
        // Keeps its size unless that is larger than the screen.
        WindowLayout::Center => centered(screen, window.width.min(w), window.height.min(h)),
        WindowLayout::Full | WindowLayout::NextScreen => return None,
    })
}

/// The same relative place on another screen, never larger than it.
pub fn move_to_screen(from: Area, to: Area, window: Area) -> Area {
    let scale = |offset: i32, free_from: i32, free_to: i32| {
        if free_from <= 0 || free_to <= 0 {
            return 0;
        }
        let moved = i64::from(offset.clamp(0, free_from)) * i64::from(free_to);
        i32::try_from(moved / i64::from(free_from)).unwrap_or(0)
    };
    let width = window.width.min(to.width);
    let height = window.height.min(to.height);
    Area {
        x: to.x + scale(window.x - from.x, from.width - width, to.width - width),
        y: to.y + scale(window.y - from.y, from.height - height, to.height - height),
        width,
        height,
    }
}

/// For a window whose size can't change: it keeps its size, in the middle of its new place.
pub fn centered(place: Area, width: i32, height: i32) -> Area {
    Area {
        x: place.x + (place.width - width) / 2,
        y: place.y + (place.height - height) / 2,
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn area(x: i32, y: i32, width: i32, height: i32) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }
    /// A screen to the left of the main one, with an odd width.
    const SCREEN: Area = area(-1921, 40, 1921, 1040);
    const WINDOW: Area = area(-1500, 100, 800, 600);

    #[test]
    fn halves_cover_the_screen_without_a_gap() {
        let place = |layout| place_on_screen(layout, SCREEN, WINDOW).unwrap();
        let (left, right) = (place(WindowLayout::Left), place(WindowLayout::Right));
        assert_eq!(left, area(-1921, 40, 960, 1040));
        assert_eq!(
            (right.x, right.x + right.width),
            (left.x + left.width, SCREEN.x + SCREEN.width)
        );
        let (top, bottom) = (place(WindowLayout::Top), place(WindowLayout::Bottom));
        assert_eq!(bottom.y, top.y + top.height);
        assert_eq!(bottom.y + bottom.height, 1080);
        let third = place(WindowLayout::RightThird);
        assert_eq!(third.x + third.width, 0);
    }

    #[test]
    fn a_centred_window_keeps_its_size_and_fits() {
        let place = |window| place_on_screen(WindowLayout::Center, SCREEN, window).unwrap();
        assert_eq!(place(WINDOW), area(-1361, 260, 800, 600));
        assert_eq!(place(area(0, 0, 5000, 5000)), SCREEN);
    }

    #[test]
    fn another_screen_keeps_the_relative_place() {
        let other = area(0, 0, 1280, 700);
        let moved = move_to_screen(area(0, 0, 1920, 1080), other, area(1120, 480, 800, 600));
        assert_eq!(moved, area(480, 100, 800, 600));
        let large = move_to_screen(area(0, 0, 3840, 2160), other, area(10, 10, 3000, 2000));
        assert_eq!(large, other);
    }

    /// The UI's list and this one must name the same layouts.
    #[test]
    fn matches_the_list_in_the_ui() {
        let ui = include_str!("../../../src/launcher/windowLayouts.ts");
        let mut ui_ids: Vec<&str> = ui
            .lines()
            .filter_map(|line| line.split("{ id: '").nth(1)?.split('\'').next())
            .collect();
        let mut ids: Vec<&str> = LAYOUTS.iter().map(|(id, _)| *id).collect();
        ui_ids.sort_unstable();
        ids.sort_unstable();
        assert_eq!(ui_ids, ids);
        assert!(resolve_layout("Left").is_err());
    }
}
