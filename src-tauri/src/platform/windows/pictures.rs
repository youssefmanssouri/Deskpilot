//! Reading, resizing and writing pictures with the Windows Imaging Component, which already
//! knows every format this PC can show.

use super::com::{on_com_thread, take_pwstr};
use crate::core::pictures::{Picture, PictureFormat, fit_within};
use crate::error::DomainError;
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_ContainerFormatPng,
    GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGRA, IWICBitmapSource,
    IWICImagingFactory, WICBitmapCacheOnLoad, WICBitmapDitherTypeNone, WICBitmapEncoderNoCache,
    WICBitmapInterpolationModeFant, WICBitmapPaletteTypeCustom, WICBitmapTransformFlipHorizontal,
    WICBitmapTransformFlipVertical, WICBitmapTransformOptions, WICBitmapTransformRotate0,
    WICBitmapTransformRotate90, WICBitmapTransformRotate180, WICBitmapTransformRotate270,
    WICDecodeMetadataCacheOnDemand,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FOLDERID_Pictures, FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT, FileSaveDialog, IFileSaveDialog,
    IShellItem, KF_FLAG_DEFAULT, SHCreateMemStream, SHGetKnownFolderItem, SIGDN_FILESYSPATH,
};
use windows::core::{Error, HRESULT, HSTRING, Interface, Result as WinResult, w};

/// Bigger picture files are not opened.
const MAX_FILE_BYTES: u64 = 200 * 1024 * 1024;
/// 50 megapixels for each of four bytes.
const MAX_PIXEL_BYTES: usize = 200 * 1024 * 1024;

fn unreadable() -> DomainError {
    DomainError::OperationFailed("Windows can't open this picture.".to_string())
}

fn describe(e: &Error) -> String {
    format!("{:#010x}", e.code().0)
}

fn too_big() -> Error {
    Error::from_hresult(HRESULT(0x8007_000E_u32 as i32)) // E_OUTOFMEMORY
}

fn factory() -> WinResult<IWICImagingFactory> {
    // SAFETY: documented COM call; the thread has COM initialized.
    unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
}

fn memory_stream(bytes: &[u8]) -> WinResult<IStream> {
    // SAFETY: Windows copies `bytes`.
    unsafe { SHCreateMemStream(Some(bytes)) }.ok_or_else(too_big)
}

/// How a photo was held, as cameras store it (EXIF orientation), as turns for WIC.
fn turn_for(orientation: u16) -> WICBitmapTransformOptions {
    let (turn, flip) = match orientation {
        2 => (WICBitmapTransformRotate0, WICBitmapTransformFlipHorizontal),
        3 => (WICBitmapTransformRotate180, WICBitmapTransformRotate0),
        4 => (WICBitmapTransformRotate0, WICBitmapTransformFlipVertical),
        5 => (WICBitmapTransformRotate90, WICBitmapTransformFlipHorizontal),
        6 => (WICBitmapTransformRotate90, WICBitmapTransformRotate0),
        7 => (
            WICBitmapTransformRotate270,
            WICBitmapTransformFlipHorizontal,
        ),
        8 => (WICBitmapTransformRotate270, WICBitmapTransformRotate0),
        _ => (WICBitmapTransformRotate0, WICBitmapTransformRotate0),
    };
    WICBitmapTransformOptions(turn.0 | flip.0)
}

fn decode(bytes: &[u8], within: Option<(u32, u32)>) -> WinResult<Picture> {
    let factory = factory()?;
    let stream = memory_stream(bytes)?;
    // SAFETY: documented COM calls; every buffer is as long as it says.
    unsafe {
        let decoder = factory.CreateDecoderFromStream(
            &stream,
            std::ptr::null(),
            WICDecodeMetadataCacheOnDemand,
        )?;
        let frame = decoder.GetFrame(0)?;
        let orientation = frame
            .GetMetadataQueryReader()
            .and_then(|metadata| {
                let mut value = PROPVARIANT::default();
                metadata.GetMetadataByName(w!("/app1/ifd/{ushort=274}"), &mut value)?;
                u16::try_from(&value)
            })
            .unwrap_or(1);
        let is_turned = orientation >= 5;
        let mut source: IWICBitmapSource = frame.cast()?;
        let (mut width, mut height) = (0, 0);
        source.GetSize(&mut width, &mut height)?;
        if width == 0 || height == 0 {
            return Err(too_big());
        }
        if let Some((max_width, max_height)) = within {
            let limit = if is_turned {
                (max_height, max_width)
            } else {
                (max_width, max_height)
            };
            let (w, h) = fit_within((width, height), limit);
            if (w, h) != (width, height) {
                let scaler = factory.CreateBitmapScaler()?;
                scaler.Initialize(&source, w, h, WICBitmapInterpolationModeFant)?;
                source = scaler.cast()?;
                (width, height) = (w, h);
            }
        }
        let size = width as usize * height as usize * 4;
        if size > MAX_PIXEL_BYTES {
            return Err(too_big());
        }
        let converter = factory.CreateFormatConverter()?;
        converter.Initialize(
            &source,
            &GUID_WICPixelFormat32bppBGRA,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )?;
        source = converter.cast()?;
        if orientation > 1 {
            // Turning reads pixels in another order, so they are kept in memory first.
            let cached = factory.CreateBitmapFromSource(&source, WICBitmapCacheOnLoad)?;
            let rotator = factory.CreateBitmapFlipRotator()?;
            rotator.Initialize(&cached, turn_for(orientation))?;
            source = rotator.cast()?;
            if is_turned {
                (width, height) = (height, width);
            }
        }
        let mut bgra = vec![0; size];
        source.CopyPixels(std::ptr::null(), width * 4, &mut bgra)?;
        Ok(Picture {
            width,
            height,
            bgra,
        })
    }
}

fn encode(picture: &Picture, format: PictureFormat) -> WinResult<Vec<u8>> {
    let factory = factory()?;
    let stream = memory_stream(&[])?;
    let (container, mut pixels, stride, bytes) = match format {
        PictureFormat::Png => (
            &GUID_ContainerFormatPng,
            GUID_WICPixelFormat32bppBGRA,
            picture.width * 4,
            picture.bgra.clone(),
        ),
        PictureFormat::Jpg => (
            &GUID_ContainerFormatJpeg,
            GUID_WICPixelFormat24bppBGR,
            picture.width * 3,
            picture.on_white(),
        ),
    };
    let expected = pixels;
    // SAFETY: documented COM calls; `bytes` holds `height` rows of `stride` bytes.
    unsafe {
        let encoder = factory.CreateEncoder(container, std::ptr::null())?;
        encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
        let mut frame = None;
        encoder.CreateNewFrame(&mut frame, std::ptr::null_mut())?;
        let frame = frame.ok_or_else(too_big)?;
        frame.Initialize(None)?;
        frame.SetSize(picture.width, picture.height)?;
        frame.SetPixelFormat(&mut pixels)?;
        if pixels != expected {
            return Err(Error::from_hresult(HRESULT(0x8898_2F80_u32 as i32)));
        }
        frame.WritePixels(picture.height, stride, &bytes)?;
        frame.Commit()?;
        encoder.Commit()?;

        let mut info = STATSTG::default();
        stream.Stat(&mut info, STATFLAG_NONAME)?;
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut file = vec![0; usize::try_from(info.cbSize).map_err(|_| too_big())?];
        let mut read = 0;
        stream
            .Read(
                file.as_mut_ptr().cast(),
                u32::try_from(file.len()).map_err(|_| too_big())?,
                Some(&mut read),
            )
            .ok()?;
        file.truncate(read as usize);
        Ok(file)
    }
}

/// Reads a picture file, made smaller to fit `within` when given, and turned upright.
pub fn read_picture(path: &Path, within: Option<(u32, u32)>) -> Result<Picture, DomainError> {
    let size = std::fs::metadata(path).map_err(|_| unreadable())?.len();
    if size > MAX_FILE_BYTES {
        return Err(unreadable());
    }
    decode_picture(std::fs::read(path).map_err(|_| unreadable())?, within)
}

pub fn decode_picture(file: Vec<u8>, within: Option<(u32, u32)>) -> Result<Picture, DomainError> {
    on_com_thread("deskpilot-picture", move || {
        decode(&file, within).map_err(|e| describe(&e))
    })
    .map_err(|_| unreadable())
}

pub fn encode_picture(picture: Picture, format: PictureFormat) -> Result<Vec<u8>, DomainError> {
    on_com_thread("deskpilot-picture", move || {
        encode(&picture, format).map_err(|e| describe(&e))
    })
    .map_err(|_| DomainError::OperationFailed("This picture couldn't be made.".to_string()))
}

/// Asks where to save a picture, in Windows' own dialog. `None` when the user cancels.
pub fn pick_picture_place(window: usize, name: &str) -> Result<Option<PathBuf>, DomainError> {
    let name = HSTRING::from(name);
    on_com_thread("deskpilot-save-picture", move || {
        let types = [COMDLG_FILTERSPEC {
            pszName: w!("PNG"),
            pszSpec: w!("*.png"),
        }];
        // SAFETY: documented COM calls on a thread with COM initialized. `window` is DeskPilot's
        // own window; the dialog runs its own message loop until it closes.
        let picked = unsafe {
            CoCreateInstance::<_, IFileSaveDialog>(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
                .and_then(|dialog| {
                    dialog.SetOptions(
                        dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT,
                    )?;
                    dialog.SetFileTypes(&types)?;
                    dialog.SetDefaultExtension(w!("png"))?;
                    dialog.SetFileName(&name)?;
                    if let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(
                        &FOLDERID_Pictures,
                        KF_FLAG_DEFAULT,
                        None,
                    ) {
                        dialog.SetDefaultFolder(&folder)?;
                    }
                    dialog.Show(Some(HWND(window as *mut _)))?;
                    dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)
                })
        };
        match picked {
            Ok(path) => Ok(take_pwstr(path).map(PathBuf::from)),
            Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(None),
            Err(e) => Err(describe(&e)),
        }
    })
    .map_err(|_| DomainError::OperationFailed("Windows couldn't show the save dialog.".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Picture {
        // Four pixels wide, two high: red, green, blue, white; then half-transparent red.
        let mut bgra = vec![
            0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255,
        ];
        bgra.extend([0, 0, 255, 128].repeat(4));
        Picture {
            width: 4,
            height: 2,
            bgra,
        }
    }

    #[test]
    fn a_png_keeps_every_pixel() {
        let file = encode_picture(sample(), PictureFormat::Png).unwrap();
        assert!(file.starts_with(b"\x89PNG"));
        assert_eq!(decode_picture(file, None).unwrap(), sample());
    }

    #[test]
    fn a_jpg_can_be_made_smaller() {
        let big = Picture {
            width: 200,
            height: 100,
            bgra: [10, 20, 200, 255].repeat(20_000),
        };
        let file = encode_picture(big, PictureFormat::Jpg).unwrap();
        assert!(file.starts_with(&[0xFF, 0xD8]));
        let small = decode_picture(file, Some((50, 50))).unwrap();
        assert_eq!((small.width, small.height), (50, 25));
        assert!(small.bgra[2] > 180 && small.bgra[0] < 40);
    }

    #[test]
    fn other_files_are_refused() {
        assert!(decode_picture(b"not a picture".to_vec(), None).is_err());
    }
}
