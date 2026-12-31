//! What a file is, for the preview in the quick launcher. No Windows dependencies.

use std::path::Path;

/// Enough for a page of text in the launcher.
pub const MAX_TEXT_CHARS: usize = 3000;
/// Read from the start of a text file; a character takes up to four bytes.
pub const MAX_TEXT_BYTES: u64 = 4 * MAX_TEXT_CHARS as u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewKind {
    Picture,
    Pdf,
    Text,
    /// Windows may have a thumbnail for it, as for videos and documents.
    Other,
}

const PICTURES: [&str; 11] = [
    "jpg", "jpeg", "png", "gif", "bmp", "webp", "tif", "tiff", "heic", "avif", "ico",
];
const TEXTS: [&str; 27] = [
    "txt", "md", "csv", "log", "json", "xml", "yml", "yaml", "toml", "ini", "cfg", "srt", "html",
    "css", "scss", "js", "jsx", "ts", "tsx", "py", "rs", "java", "c", "cpp", "h", "cs", "sql",
];

/// The extension in lower case, without its dot; empty when there is none.
pub fn extension_of(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

pub fn is_picture(path: &Path) -> bool {
    PICTURES.contains(&extension_of(path).as_str())
}

pub fn preview_kind(path: &Path) -> PreviewKind {
    let extension = extension_of(path);
    if is_picture(path) {
        PreviewKind::Picture
    } else if extension == "pdf" {
        PreviewKind::Pdf
    } else if TEXTS.contains(&extension.as_str()) {
        PreviewKind::Text
    } else {
        PreviewKind::Other
    }
}

/// The start of a text file, whatever its encoding, without characters that can't be shown.
pub fn decode_text(bytes: &[u8]) -> String {
    let utf16 = |unit: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| unit(*b))
            .collect();
        String::from_utf16_lossy(&units)
    };
    let text = match bytes {
        [0xFF, 0xFE, ..] => utf16(u16::from_le_bytes),
        [0xFE, 0xFF, ..] => utf16(u16::from_be_bytes),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    };
    text.replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(MAX_TEXT_CHARS)
        .collect::<String>()
        .trim_end_matches('\u{FFFD}')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_recognized_by_their_extension() {
        for (name, kind) in [
            ("Photo.JPG", PreviewKind::Picture),
            ("invoice.pdf", PreviewKind::Pdf),
            ("notes.txt", PreviewKind::Text),
            ("film.mp4", PreviewKind::Other),
            ("README", PreviewKind::Other),
        ] {
            assert_eq!(preview_kind(Path::new(name)), kind, "{name}");
        }
    }

    #[test]
    fn text_is_read_in_the_usual_encodings() {
        assert_eq!(
            decode_text(b"\xEF\xBB\xBFcaf\xC3\xA9\r\nok\x07"),
            "café\nok"
        );
        assert_eq!(decode_text(&[0xFF, 0xFE, 0x68, 0, 0x69, 0]), "hi");
        assert_eq!(decode_text(&[0xFE, 0xFF, 0, 0x68, 0, 0x69]), "hi");
        // Cut in the middle of a character.
        assert_eq!(decode_text(b"caf\xC3"), "caf");
        assert_eq!(decode_text(&[b'a'; 9000]).len(), MAX_TEXT_CHARS);
        assert_eq!(decode_text(b""), "");
    }
}
