//! A picture of one screen, and the text in a picture. Both happen only when the user asks, and
//! only on this PC.

use super::com::on_com_thread;
use crate::core::pictures::Picture;
use crate::core::screen_text::{TextPiece, join_lines};
use crate::error::DomainError;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows_sys::Win32::Foundation::{POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap,
    CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, GetMonitorInfoW,
    MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, ReleaseDC, SRCCOPY, SelectObject,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

pub struct ScreenPicture {
    pub picture: Picture,
    /// Where this screen starts, in physical pixels of the whole desktop.
    pub left: i32,
    pub top: i32,
}

/// The screen the mouse pointer is on.
fn current_screen() -> Option<RECT> {
    let mut pointer = POINT { x: 0, y: 0 };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: both structures are valid and the size of the second is set. Without a pointer
    // position, the main screen at (0, 0) is used.
    unsafe {
        GetCursorPos(&mut pointer);
        let monitor = MonitorFromPoint(pointer, MONITOR_DEFAULTTONEAREST);
        (GetMonitorInfoW(monitor, &mut info) != 0).then_some(info.rcMonitor)
    }
}

fn copy_pixels(area: &RECT) -> Option<Picture> {
    let (width, height) = (area.right - area.left, area.bottom - area.top);
    let size = usize::try_from(width)
        .ok()?
        .checked_mul(usize::try_from(height).ok()? * 4)?;
    let mut bgra = vec![0_u8; size];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top row first
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: every handle is released on this thread, and the buffer holds exactly the
    // `height` rows of 32-bit pixels that `info` describes.
    let copied = unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let old = SelectObject(memory, bitmap);
        let drawn = BitBlt(
            memory,
            0,
            0,
            width,
            height,
            screen,
            area.left,
            area.top,
            SRCCOPY | CAPTUREBLT,
        );
        SelectObject(memory, old);
        let rows = GetDIBits(
            memory,
            bitmap,
            0,
            height as u32,
            bgra.as_mut_ptr().cast(),
            &mut info,
            DIB_RGB_COLORS,
        );
        DeleteObject(bitmap);
        DeleteDC(memory);
        ReleaseDC(std::ptr::null_mut(), screen);
        drawn != 0 && rows == height
    };
    if !copied {
        return None;
    }
    for pixel in bgra.as_chunks_mut::<4>().0 {
        pixel[3] = 255;
    }
    Some(Picture {
        width: width as u32,
        height: height as u32,
        bgra,
    })
}

pub fn capture_screen() -> Result<ScreenPicture, DomainError> {
    current_screen()
        .and_then(|area| {
            Some(ScreenPicture {
                picture: copy_pixels(&area)?,
                left: area.left,
                top: area.top,
            })
        })
        .ok_or_else(|| {
            DomainError::OperationFailed("Windows couldn't take a picture of the screen.".into())
        })
}

fn recognize(picture: &Picture) -> windows::core::Result<Option<String>> {
    let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() else {
        return Ok(None);
    };
    let writer = DataWriter::new()?;
    writer.WriteBytes(&picture.bgra)?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer()?,
        BitmapPixelFormat::Bgra8,
        picture.width as i32,
        picture.height as i32,
    )?;
    let result = engine.RecognizeAsync(&bitmap)?.join()?;
    let mut pieces = Vec::new();
    for line in result.Lines()? {
        let mut piece = TextPiece {
            text: line.Text()?.to_string_lossy(),
            left: f32::MAX,
            top: f32::MAX,
            right: 0.0,
            bottom: 0.0,
        };
        for word in line.Words()? {
            let place = word.BoundingRect()?;
            piece.left = piece.left.min(place.X);
            piece.top = piece.top.min(place.Y);
            piece.right = piece.right.max(place.X + place.Width);
            piece.bottom = piece.bottom.max(place.Y + place.Height);
        }
        pieces.push(piece);
    }
    Ok(Some(join_lines(pieces)))
}

/// Reads the text in a picture with the language packs of this PC. Empty when there is none.
pub fn read_text(picture: Picture) -> Result<String, DomainError> {
    let longest = OcrEngine::MaxImageDimension().unwrap_or(2600);
    if picture.width.max(picture.height) > longest {
        return Err(DomainError::InvalidInput(
            "Choose a smaller part of the screen.".to_string(),
        ));
    }
    on_com_thread("deskpilot-read-text", move || {
        recognize(&picture).map_err(|e| format!("{:#010x}", e.code().0))
    })
    .map_err(|_| DomainError::OperationFailed("Windows couldn't read this text.".to_string()))?
    .ok_or_else(|| {
        DomainError::OperationFailed(
            "Windows has no text recognition for your language. You can add it in Settings, under Language."
                .to_string(),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_whole_screen_is_copied() {
        // Build machines can run without a desktop to copy.
        let Ok(screen) = capture_screen() else {
            return;
        };
        let picture = screen.picture;
        assert_eq!(
            picture.bgra.len(),
            picture.width as usize * picture.height as usize * 4
        );
    }
}
