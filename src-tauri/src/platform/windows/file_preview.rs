//! The first page of a PDF, and the thumbnails Windows makes for videos and documents.

use super::com::on_com_thread;
use crate::core::pictures::Picture;
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC, GetDIBits,
    GetObjectW, HBITMAP, ReleaseDC,
};
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY,
};
use windows::core::{HSTRING, Result as WinResult};

const MAX_PDF_BYTES: u64 = 50 * 1024 * 1024;

/// True when reading the file would first download it, as for files kept only in OneDrive.
pub fn is_online_only(path: &Path) -> bool {
    const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    std::fs::metadata(path).is_ok_and(|m| {
        m.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0
    })
}

fn open_pdf(bytes: &[u8]) -> WinResult<PdfDocument> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.FlushAsync()?.join()?;
    writer.DetachStream()?;
    PdfDocument::LoadFromStreamAsync(&stream)?.join()
}

fn render(document: &PdfDocument, width: u32) -> WinResult<Vec<u8>> {
    let page = document.GetPage(0)?;
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth(width)?;
    let stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)?
        .join()?;
    let size = u32::try_from(stream.Size()?).unwrap_or(0);
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
    let mut png = vec![0; reader.LoadAsync(size)?.join()? as usize];
    reader.ReadBytes(&mut png)?;
    Ok(png)
}

fn with_pdf<T: Send + 'static>(
    path: &Path,
    use_it: impl FnOnce(&PdfDocument) -> WinResult<T> + Send + 'static,
) -> Option<T> {
    if std::fs::metadata(path).ok()?.len() > MAX_PDF_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    on_com_thread("deskpilot-pdf", move || {
        open_pdf(&bytes)
            .and_then(|document| use_it(&document))
            .map_err(|e| format!("{:#010x}", e.code().0))
    })
    .ok()
}

/// Number of pages; `None` for damaged and locked files.
pub fn pdf_pages(path: &Path) -> Option<u32> {
    with_pdf(path, PdfDocument::PageCount)
}

/// The first page as a PNG, `width` pixels wide.
pub fn pdf_first_page(path: &Path, width: u32) -> Option<Vec<u8>> {
    with_pdf(path, move |document| render(document, width))
}

fn pixels_of(bitmap: HBITMAP) -> Option<Picture> {
    let mut shape = BITMAP::default();
    // SAFETY: the structure has the size that is passed.
    let known = unsafe {
        GetObjectW(
            bitmap.into(),
            size_of::<BITMAP>() as i32,
            Some((&raw mut shape).cast()),
        )
    };
    let (width, height) = (shape.bmWidth, shape.bmHeight.abs());
    if known == 0 || width <= 0 || height <= 0 {
        return None;
    }
    let mut bgra = vec![0; width as usize * height as usize * 4];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top row first
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: the buffer holds the rows `info` describes; the DC is released.
    let rows = unsafe {
        let screen = GetDC(None);
        let rows = GetDIBits(
            screen,
            bitmap,
            0,
            height as u32,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, screen);
        rows
    };
    if rows != height {
        return None;
    }
    // Thumbnails without see-through parts leave the opacity at zero.
    if bgra.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
        bgra.as_chunks_mut::<4>()
            .0
            .iter_mut()
            .for_each(|p| p[3] = 255);
    }
    Some(Picture {
        width: width as u32,
        height: height as u32,
        bgra,
    })
}

/// The thumbnail File Explorer shows, if there is one.
pub fn thumbnail(path: &Path, size: u32) -> Option<Picture> {
    let path = HSTRING::from(path);
    on_com_thread("deskpilot-thumbnail", move || {
        let side = i32::try_from(size).unwrap_or(512);
        // SAFETY: documented COM calls; the bitmap is ours and deleted after reading it.
        unsafe {
            let bitmap = SHCreateItemFromParsingName::<_, _, IShellItemImageFactory>(&path, None)
                .and_then(|item| item.GetImage(SIZE { cx: side, cy: side }, SIIGBF_THUMBNAILONLY))
                .map_err(|e| format!("{:#010x}", e.code().0))?;
            let picture = pixels_of(bitmap);
            let _ = DeleteObject(bitmap.into());
            picture.ok_or_else(|| "no pixels".to_string())
        }
    })
    .ok()
}
