//! Clipboard history for the quick launcher. Off until the user turns it on.
//!
//! - The last [`MAX_RECENT`] copied texts and pictures live in memory only, and are gone when
//!   DeskPilot quits. Only the ones the user chose to keep are written to disk, in a folder of
//!   their own under the local (non-roaming) app-data folder.
//! - The UI receives an opaque ID, a short preview and a small thumbnail. The full text and
//!   picture stay here and go back to the Windows clipboard when an item is pasted.
//! - Pictures are kept as Windows gives them ("DIB": a header followed by the pixels).
//! - No Tauri or Windows dependencies, so it is unit-testable on any platform.

use crate::core::persistence::write_atomic;
use crate::error::DomainError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Copies remembered besides the kept ones.
pub const MAX_RECENT: usize = 50;
pub const MAX_KEPT: usize = 50;
/// Longer texts are not remembered.
pub const MAX_TEXT_BYTES: usize = 500_000;
/// Enough for a 4K screenshot. Larger pictures are not remembered.
pub const MAX_PICTURE_BYTES: usize = 40 * 1024 * 1024;
/// Memory all pictures may use together; the oldest ones that are not kept go first.
const MAX_ALL_PICTURES_BYTES: usize = 120 * 1024 * 1024;
const MAX_PREVIEW_CHARS: usize = 300;
/// Edge length in pixels of thumbnails sent to the UI (matches `APP_ICON_SIZE` there).
pub const THUMBNAIL_SIZE: usize = 64;

const KEPT_FILE_NAME: &str = "kept.json";
const PICTURE_EXTENSION: &str = "dib";
const FORMAT_VERSION: u32 = 1;

/// A copied picture whose header and size have been checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    dib: Vec<u8>,
    width: usize,
    height: usize,
    top_down: bool,
    bytes_per_pixel: usize,
    pixels_at: usize,
}

impl Picture {
    /// Reads an uncompressed 24 or 32-bit picture, which is what Windows offers for every
    /// screenshot and copied image. Anything else, or incomplete data, gives `None`.
    pub fn from_dib(mut dib: Vec<u8>) -> Option<Self> {
        let u16_at = |at: usize| Some(u16::from_le_bytes(dib.get(at..at + 2)?.try_into().ok()?));
        let u32_at = |at: usize| Some(u32::from_le_bytes(dib.get(at..at + 4)?.try_into().ok()?));
        let header = usize::try_from(u32_at(0)?).ok()?;
        if !(40..=256).contains(&header) {
            return None;
        }
        let width = usize::try_from(u32_at(4)?.cast_signed()).ok()?;
        let raw_height = u32_at(8)?.cast_signed();
        let height = usize::try_from(raw_height.unsigned_abs()).ok()?;
        let bits = u16_at(14)?;
        let compression = u32_at(16)?;
        let colours = usize::try_from(u32_at(32)?).ok()?;
        const RGB: u32 = 0;
        const BITFIELDS: u32 = 3;
        let masks = match (bits, compression) {
            (24 | 32, RGB) => 0,
            // Only the usual blue, green, red order.
            (32, BITFIELDS) => {
                if [u32_at(40)?, u32_at(44)?, u32_at(48)?] != [0xff_0000, 0xff00, 0xff] {
                    return None;
                }
                if header == 40 { 12 } else { 0 }
            }
            _ => return None,
        };
        if width == 0 || height == 0 || width > 32_768 || height > 32_768 || colours > 256 {
            return None;
        }
        let bytes_per_pixel = usize::from(bits / 8);
        let pixels_at = header + masks + colours * 4;
        let size = pixels_at + (width * bytes_per_pixel).next_multiple_of(4) * height;
        if size > MAX_PICTURE_BYTES || dib.len() < size {
            return None;
        }
        dib.truncate(size);
        Some(Self {
            dib,
            width,
            height,
            top_down: raw_height < 0,
            bytes_per_pixel,
            pixels_at,
        })
    }

    pub fn dib(&self) -> &[u8] {
        &self.dib
    }

    /// The middle of the picture as opaque RGBA, [`THUMBNAIL_SIZE`] pixels wide and high.
    pub fn thumbnail(&self) -> Vec<u8> {
        let side = self.width.min(self.height);
        let (left, top) = ((self.width - side) / 2, (self.height - side) / 2);
        let stride = (self.width * self.bytes_per_pixel).next_multiple_of(4);
        // Averages a few evenly spread pixels per thumbnail pixel, so text and lines stay smooth.
        const SAMPLES: usize = 3;
        let spot = |i: usize| (2 * i + 1) * side / (2 * THUMBNAIL_SIZE * SAMPLES);
        let mut out = Vec::with_capacity(THUMBNAIL_SIZE * THUMBNAIL_SIZE * 4);
        for y in 0..THUMBNAIL_SIZE {
            for x in 0..THUMBNAIL_SIZE {
                let mut sum = [0usize; 3];
                for sy in 0..SAMPLES {
                    let row = top + spot(y * SAMPLES + sy);
                    let row = if self.top_down {
                        row
                    } else {
                        self.height - 1 - row
                    };
                    for sx in 0..SAMPLES {
                        let column = left + spot(x * SAMPLES + sx);
                        let at = self.pixels_at + row * stride + column * self.bytes_per_pixel;
                        for (total, value) in sum.iter_mut().zip(&self.dib[at..at + 3]) {
                            *total += usize::from(*value);
                        }
                    }
                }
                let [blue, green, red] =
                    sum.map(|total| u8::try_from(total / (SAMPLES * SAMPLES)).unwrap_or(u8::MAX));
                out.extend([red, green, blue, u8::MAX]);
            }
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipContent {
    Text(String),
    Picture(Picture),
}

impl ClipContent {
    /// The same content always has the same ID, so copying something again moves it to the top.
    fn id(&self) -> String {
        let mut hash = Sha256::new();
        match self {
            Self::Text(text) => {
                hash.update(b"text");
                hash.update(text.as_bytes());
            }
            Self::Picture(picture) => {
                hash.update(b"picture");
                hash.update(&picture.dib);
            }
        }
        let hex: String = hash.finalize()[..16]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        format!("clip_{hex}")
    }

    fn picture_bytes(&self) -> usize {
        match self {
            Self::Text(_) => 0,
            Self::Picture(picture) => picture.dib.len(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ClipKind {
    Text,
    Link,
    Color,
    Code,
    Picture,
}

/// What a copied text looks like. Only changes its icon and description.
fn classify(text: &str) -> ClipKind {
    let text = text.trim();
    let lower = text.to_ascii_lowercase();
    if !text.contains(char::is_whitespace)
        && ["http://", "https://", "www."]
            .iter()
            .any(|start| lower.starts_with(start) && lower.len() > start.len())
    {
        return ClipKind::Link;
    }
    if let Some(hex) = text.strip_prefix('#')
        && matches!(hex.len(), 3 | 6)
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return ClipKind::Color;
    }
    const TOOLS: [&str; 14] = [
        "npm ", "npx ", "git ", "cargo ", "pip ", "docker ", "cd ", "sudo ", "curl ", "winget ",
        "python ", "node ", "dotnet ", "kubectl ",
    ];
    let code_line = |line: &str| {
        let line = line.trim_end();
        line.ends_with(['{', '}', ';']) || line.ends_with("/>") || line.contains("=> ")
    };
    // Tool names are matched in lower case: "Git is…" starts a sentence.
    if TOOLS.iter().any(|tool| text.starts_with(tool)) || text.lines().any(code_line) {
        return ClipKind::Code;
    }
    ClipKind::Text
}

#[derive(Debug, Clone)]
struct Clip {
    id: String,
    content: ClipContent,
    source: Option<String>,
    copied_at_ms: u64,
    kept: bool,
}

/// A copied item as the UI sees it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipDto {
    pub id: String,
    pub kind: ClipKind,
    /// Start of the text on one line. Empty for a picture.
    pub preview: String,
    /// Name of the app it was copied from, when known.
    pub source: Option<String>,
    pub copied_at_ms: u64,
    pub kept: bool,
    /// Pixel size of a picture.
    pub width: Option<usize>,
    pub height: Option<usize>,
}

impl From<&Clip> for ClipDto {
    fn from(clip: &Clip) -> Self {
        let (kind, preview, size) = match &clip.content {
            ClipContent::Text(text) => (classify(text), preview(text), None),
            ClipContent::Picture(p) => {
                (ClipKind::Picture, String::new(), Some((p.width, p.height)))
            }
        };
        Self {
            id: clip.id.clone(),
            kind,
            preview,
            source: clip.source.clone(),
            copied_at_ms: clip.copied_at_ms,
            kept: clip.kept,
            width: size.map(|s| s.0),
            height: size.map(|s| s.1),
        }
    }
}

fn preview(text: &str) -> String {
    let mut out = String::new();
    let mut chars = 0;
    for word in text.split_whitespace() {
        if chars >= MAX_PREVIEW_CHARS {
            break;
        }
        if chars > 0 {
            out.push(' ');
            chars += 1;
        }
        for c in word
            .chars()
            .take(MAX_PREVIEW_CHARS - chars.min(MAX_PREVIEW_CHARS))
        {
            out.push(c);
            chars += 1;
        }
    }
    out
}

/// One kept item in `kept.json`. A picture is stored next to it, in a file named after its ID.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeptEntry {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    source: Option<String>,
    copied_at_ms: u64,
}

#[derive(Serialize, Deserialize)]
struct KeptFile {
    version: u32,
    clips: Vec<KeptEntry>,
}

#[derive(Default)]
struct Inner {
    enabled: bool,
    /// Newest first.
    clips: Vec<Clip>,
    folder: Option<PathBuf>,
}

/// Holds the copied items. Everything it is given is refused while history is off.
#[derive(Default)]
pub struct ClipboardStore {
    inner: Mutex<Inner>,
}

impl ClipboardStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Uses `folder` for kept items and turns history on or off, reading the kept items when on.
    /// Never deletes: a damaged settings file must not cost the user what they kept.
    pub fn attach_folder(&self, folder: Option<PathBuf>, enabled: bool) {
        let mut inner = self.lock();
        inner.folder = folder;
        turn(&mut inner, enabled);
    }

    /// Turning history off forgets everything, including the kept items.
    pub fn set_enabled(&self, enabled: bool) -> Result<(), DomainError> {
        turn(&mut self.lock(), enabled);
        if enabled { Ok(()) } else { self.clear() }
    }

    /// Adds a copy, or moves the same content back to the top. Returns false when it is not
    /// remembered: history is off, or it is empty or too large.
    pub fn add(&self, content: ClipContent, source: Option<String>, copied_at_ms: u64) -> bool {
        match &content {
            ClipContent::Text(text) if text.trim().is_empty() || text.len() > MAX_TEXT_BYTES => {
                return false;
            }
            _ => {}
        }
        let id = content.id();
        let mut inner = self.lock();
        if !inner.enabled {
            return false;
        }
        let kept = match inner.clips.iter().position(|c| c.id == id) {
            Some(at) => inner.clips.remove(at).kept,
            None => false,
        };
        let clip = Clip {
            id,
            content,
            source,
            copied_at_ms,
            kept,
        };
        inner.clips.insert(0, clip);
        trim(&mut inner.clips);
        // A kept item that was copied again has a new time. Not critical if this fails.
        if kept {
            let _ = save_kept(&inner);
        }
        true
    }

    pub fn list(&self) -> Vec<ClipDto> {
        self.lock().clips.iter().map(ClipDto::from).collect()
    }

    /// Number of remembered items, and how many of them are kept.
    pub fn counts(&self) -> (usize, usize) {
        let inner = self.lock();
        let kept = inner.clips.iter().filter(|c| c.kept).count();
        (inner.clips.len(), kept)
    }

    pub fn content(&self, id: &str) -> Result<ClipContent, DomainError> {
        self.lock()
            .clips
            .iter()
            .find(|c| c.id == id)
            .map(|c| c.content.clone())
            .ok_or_else(gone)
    }

    pub fn thumbnail(&self, id: &str) -> Option<Vec<u8>> {
        match self.content(id) {
            Ok(ClipContent::Picture(picture)) => Some(picture.thumbnail()),
            _ => None,
        }
    }

    /// Kept items survive a restart and are never pushed out by newer copies.
    pub fn set_kept(&self, id: &str, kept: bool) -> Result<(), DomainError> {
        let mut inner = self.lock();
        let others = inner.clips.iter().filter(|c| c.kept && c.id != id).count();
        let clip = inner
            .clips
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or_else(gone)?;
        if kept && others >= MAX_KEPT {
            return Err(DomainError::OperationFailed(format!(
                "You can keep up to {MAX_KEPT} items. Remove one first."
            )));
        }
        let before = std::mem::replace(&mut clip.kept, kept);
        if let Err(err) = save_kept(&inner) {
            if let Some(clip) = inner.clips.iter_mut().find(|c| c.id == id) {
                clip.kept = before;
            }
            return Err(err);
        }
        trim(&mut inner.clips);
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<(), DomainError> {
        let mut inner = self.lock();
        let at = inner
            .clips
            .iter()
            .position(|c| c.id == id)
            .ok_or_else(gone)?;
        if inner.clips.remove(at).kept {
            save_kept(&inner)?;
        }
        Ok(())
    }

    /// Forgets everything, including the kept items and their files.
    pub fn clear(&self) -> Result<(), DomainError> {
        let mut inner = self.lock();
        inner.clips.clear();
        save_kept(&inner)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn turn(inner: &mut Inner, enabled: bool) {
    if enabled && !inner.enabled {
        inner.clips = inner.folder.as_deref().map(read_kept).unwrap_or_default();
    }
    inner.enabled = enabled;
}

fn gone() -> DomainError {
    DomainError::NotFound("This item is no longer in the clipboard history.".to_string())
}

/// Drops the oldest items that are not kept, beyond the number and memory limits.
fn trim(clips: &mut Vec<Clip>) {
    let mut recent = 0;
    let mut picture_bytes = 0;
    clips.retain(|clip| {
        let bytes = clip.content.picture_bytes();
        let fits = clip.kept
            || (recent < MAX_RECENT
                && (bytes == 0 || picture_bytes + bytes <= MAX_ALL_PICTURES_BYTES));
        if fits {
            recent += usize::from(!clip.kept);
            picture_bytes += bytes;
        }
        fits
    });
}

fn picture_path(folder: &Path, id: &str) -> PathBuf {
    folder.join(id).with_extension(PICTURE_EXTENSION)
}

/// Makes the folder hold exactly the kept items: writes the list and missing pictures, and
/// deletes the pictures of items that are no longer kept. With nothing kept, no file is left.
fn save_kept(inner: &Inner) -> Result<(), DomainError> {
    let Some(folder) = &inner.folder else {
        return Ok(());
    };
    let kept: Vec<&Clip> = inner.clips.iter().filter(|c| c.kept).collect();
    write_kept(folder, &kept).map_err(|_| {
        DomainError::OperationFailed("The clipboard history couldn't be saved.".to_string())
    })
}

fn write_kept(folder: &Path, kept: &[&Clip]) -> std::io::Result<()> {
    if !kept.is_empty() {
        std::fs::create_dir_all(folder)?;
    }
    for clip in kept {
        let path = picture_path(folder, &clip.id);
        if let ClipContent::Picture(picture) = &clip.content
            && !path.exists()
        {
            std::fs::write(path, picture.dib())?;
        }
    }
    let list = folder.join(KEPT_FILE_NAME);
    if kept.is_empty() {
        match std::fs::remove_file(&list) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    } else {
        let file = KeptFile {
            version: FORMAT_VERSION,
            clips: kept
                .iter()
                .map(|clip| KeptEntry {
                    id: clip.id.clone(),
                    text: match &clip.content {
                        ClipContent::Text(text) => Some(text.clone()),
                        ClipContent::Picture(_) => None,
                    },
                    source: clip.source.clone(),
                    copied_at_ms: clip.copied_at_ms,
                })
                .collect(),
        };
        write_atomic(&list, &serde_json::to_string(&file)?)?;
    }
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Ok(());
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        let ours = path.extension().is_some_and(|e| e == PICTURE_EXTENSION);
        if ours && !kept.iter().any(|c| picture_path(folder, &c.id) == path) {
            std::fs::remove_file(path)?;
        }
    }
    Ok(())
}

/// Reads the kept items. The files are untrusted: anything whose content does not match its ID,
/// or that would not be accepted as a new copy, is left out.
fn read_kept(folder: &Path) -> Vec<Clip> {
    let file = std::fs::read_to_string(folder.join(KEPT_FILE_NAME))
        .ok()
        .and_then(|json| serde_json::from_str::<KeptFile>(&json).ok());
    let Some(file) = file.filter(|f| f.version == FORMAT_VERSION) else {
        return Vec::new();
    };
    let is_id = |id: &str| {
        id.strip_prefix("clip_")
            .is_some_and(|hex| hex.len() == 32 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    file.clips
        .into_iter()
        .take(MAX_KEPT)
        .filter_map(|entry| {
            if !is_id(&entry.id) {
                return None;
            }
            let content = match entry.text {
                Some(text) if text.len() <= MAX_TEXT_BYTES => ClipContent::Text(text),
                Some(_) => return None,
                None => ClipContent::Picture(Picture::from_dib(
                    std::fs::read(picture_path(folder, &entry.id)).ok()?,
                )?),
            };
            (content.id() == entry.id).then_some(Clip {
                id: entry.id,
                content,
                source: entry.source,
                copied_at_ms: entry.copied_at_ms,
                kept: true,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> ClipContent {
        ClipContent::Text(s.to_string())
    }

    /// A picture whose top half is red and bottom half is blue.
    fn dib(width: usize, height: usize, bits: u16, top_down: bool) -> Vec<u8> {
        let mut out = vec![0u8; 40];
        out[0] = 40;
        out[4..8].copy_from_slice(&u32::try_from(width).unwrap().to_le_bytes());
        let h = i32::try_from(height).unwrap();
        out[8..12].copy_from_slice(&(if top_down { -h } else { h }).to_le_bytes());
        out[12] = 1;
        out[14..16].copy_from_slice(&bits.to_le_bytes());
        for row in 0..height {
            let y = if top_down { row } else { height - 1 - row };
            let pixel: [u8; 4] = if y < height / 2 {
                [0, 0, 255, 0]
            } else {
                [255, 0, 0, 0]
            };
            let start = out.len();
            for _ in 0..width {
                out.extend(&pixel[..usize::from(bits / 8)]);
            }
            let end = start + (out.len() - start).next_multiple_of(4);
            out.resize(end, 0);
        }
        out
    }

    fn picture(width: usize, height: usize) -> ClipContent {
        ClipContent::Picture(Picture::from_dib(dib(width, height, 32, false)).unwrap())
    }

    fn store() -> ClipboardStore {
        let store = ClipboardStore::new();
        store.attach_folder(None, true);
        store
    }

    fn previews(store: &ClipboardStore) -> Vec<String> {
        store.list().into_iter().map(|c| c.preview).collect()
    }

    struct TempFolder(PathBuf);

    impl TempFolder {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("deskpilot-clips-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            Self(path)
        }

        fn open(&self) -> ClipboardStore {
            let store = ClipboardStore::new();
            store.attach_folder(Some(self.0.clone()), true);
            store
        }

        fn files(&self) -> usize {
            std::fs::read_dir(&self.0).map_or(0, Iterator::count)
        }
    }

    impl Drop for TempFolder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn remembers_nothing_until_turned_on() {
        let store = ClipboardStore::new();
        assert!(!store.add(text("secret"), None, 1));
        assert!(store.list().is_empty());
        store.set_enabled(true).unwrap();
        assert!(store.add(text("hello"), None, 1));
        store.set_enabled(false).unwrap();
        assert_eq!(store.counts(), (0, 0));
    }

    #[test]
    fn newest_first_and_the_same_copy_only_once() {
        let store = store();
        for (at, t) in ["one", "two", "one"].into_iter().enumerate() {
            store.add(text(t), None, at as u64);
        }
        assert_eq!(previews(&store), ["one", "two"]);
        assert_eq!(store.list()[0].copied_at_ms, 2);
        assert!(!store.add(text("  \n "), None, 5));
        assert!(!store.add(text(&"a".repeat(MAX_TEXT_BYTES + 1)), None, 5));
    }

    #[test]
    fn keeps_the_last_fifty_and_never_drops_a_kept_one() {
        let store = store();
        store.add(text("address"), None, 0);
        let id = store.list()[0].id.clone();
        store.set_kept(&id, true).unwrap();
        for i in 0..MAX_RECENT + 10 {
            store.add(text(&format!("copy {i}")), None, i as u64);
        }
        assert_eq!(store.counts(), (MAX_RECENT + 1, 1));
        assert_eq!(previews(&store).last().unwrap(), "address");
        // Copying it again keeps it kept.
        store.add(text("address"), None, 99);
        assert!(store.list()[0].kept);
    }

    #[test]
    fn describes_what_was_copied() {
        for (t, kind) in [
            ("Meeting moved to Thursday", ClipKind::Text),
            ("https://github.com/a", ClipKind::Link),
            ("www.example.com", ClipKind::Link),
            ("see https://github.com/a", ClipKind::Text),
            ("https://", ClipKind::Text),
            ("#FF8F6B", ClipKind::Color),
            ("#fff", ClipKind::Color),
            ("#hashtag", ClipKind::Text),
            ("#ffff", ClipKind::Text),
            ("npm run tauri dev", ClipKind::Code),
            ("Git is a tool", ClipKind::Text),
            ("fn main() {\n    run();\n}", ClipKind::Code),
        ] {
            assert_eq!(classify(t), kind, "{t}");
        }
    }

    #[test]
    fn previews_are_one_short_line() {
        assert_eq!(preview("  a\r\n\tb  c\n"), "a b c");
        assert_eq!(preview(&"é".repeat(1000)).chars().count(), 300);
        assert_eq!(preview(&"ab ".repeat(1000)).chars().count(), 300);
    }

    #[test]
    fn reads_pictures_in_both_directions_and_depths() {
        for bits in [24, 32] {
            for top_down in [false, true] {
                let picture = Picture::from_dib(dib(101, 50, bits, top_down)).unwrap();
                assert_eq!((picture.width, picture.height), (101, 50));
                let thumb = picture.thumbnail();
                assert_eq!(thumb.len(), THUMBNAIL_SIZE * THUMBNAIL_SIZE * 4);
                assert_eq!(thumb[..4], [255, 0, 0, 255], "red on top");
                assert_eq!(thumb[thumb.len() - 4..], [0, 0, 255, 255], "blue below");
            }
        }
        assert_eq!(
            Picture::from_dib(dib(1, 1, 32, false))
                .unwrap()
                .thumbnail()
                .len(),
            THUMBNAIL_SIZE * THUMBNAIL_SIZE * 4
        );
    }

    #[test]
    fn refuses_broken_or_unusual_pictures() {
        let good = dib(4, 4, 32, false);
        assert!(Picture::from_dib(Vec::new()).is_none());
        assert!(Picture::from_dib(good[..good.len() - 1].to_vec()).is_none());
        let changed = |at: usize, value: u8| {
            let mut bytes = good.clone();
            bytes[at] = value;
            Picture::from_dib(bytes)
        };
        assert!(changed(0, 12).is_none(), "old header");
        assert!(changed(7, 0x80).is_none(), "negative width");
        assert!(changed(7, 0x7f).is_none(), "huge width");
        assert!(changed(14, 8).is_none(), "palette picture");
        assert!(changed(16, 1).is_none(), "compressed");
        assert!(changed(16, 3).is_none(), "unusual colour masks");
        // Bytes after the picture are dropped, so the same picture is recognised again.
        let mut longer = good.clone();
        longer.extend([1, 2, 3]);
        assert_eq!(Picture::from_dib(longer), Picture::from_dib(good));
    }

    #[test]
    fn pictures_share_a_memory_limit() {
        let store = store();
        // About 32 MB each: three fit, the oldest go.
        for i in 0..5 {
            assert!(store.add(picture(2896, 2800 + i), None, i as u64));
        }
        let sizes: Vec<_> = store.list().iter().map(|c| c.height).collect();
        assert_eq!(sizes, [Some(2804), Some(2803), Some(2802)]);
    }

    #[test]
    fn only_kept_items_reach_the_disk_and_come_back() {
        let folder = TempFolder::new("kept");
        let store = folder.open();
        store.add(text("forgotten"), None, 1);
        store.add(text("line 1\nline 2"), Some("Notepad".into()), 2);
        store.add(picture(8, 4), None, 3);
        assert_eq!(
            folder.files(),
            0,
            "nothing is written before something is kept"
        );
        let ids: Vec<String> = store.list().into_iter().map(|c| c.id).collect();
        store.set_kept(&ids[0], true).unwrap();
        store.set_kept(&ids[1], true).unwrap();
        assert_eq!(folder.files(), 2);

        let again = folder.open();
        let list = again.list();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|c| c.kept));
        assert_eq!((list[0].width, list[0].height), (Some(8), Some(4)));
        assert_eq!(list[1].source.as_deref(), Some("Notepad"));
        assert_eq!(again.content(&ids[1]), Ok(text("line 1\nline 2")));

        again.set_kept(&ids[0], false).unwrap();
        assert_eq!(folder.files(), 1, "the picture file is deleted");
        again.remove(&ids[1]).unwrap();
        assert_eq!(folder.files(), 0);
        assert!(again.remove(&ids[1]).is_err());
    }

    #[test]
    fn clearing_and_turning_off_delete_the_files() {
        for turn_off in [false, true] {
            let folder = TempFolder::new(if turn_off { "off" } else { "clear" });
            let store = folder.open();
            store.add(text("a"), None, 1);
            store.set_kept(&store.list()[0].id, true).unwrap();
            assert_eq!(folder.files(), 1);
            if turn_off {
                store.set_enabled(false).unwrap();
            } else {
                store.clear().unwrap();
            }
            assert_eq!((folder.files(), store.counts()), (0, (0, 0)));
        }
    }

    #[test]
    fn starting_with_history_off_keeps_the_files_for_later() {
        let folder = TempFolder::new("reset");
        let store = folder.open();
        store.add(text("a"), None, 1);
        store.set_kept(&store.list()[0].id, true).unwrap();
        let store = ClipboardStore::new();
        store.attach_folder(Some(folder.0.clone()), false);
        assert_eq!((folder.files(), store.counts()), (1, (0, 0)));
        store.set_enabled(true).unwrap();
        assert_eq!(store.counts(), (1, 1));
    }

    #[test]
    fn changed_files_are_ignored() {
        let folder = TempFolder::new("changed");
        let store = folder.open();
        store.add(text("original"), None, 1);
        store.set_kept(&store.list()[0].id, true).unwrap();
        let list = folder.0.join(KEPT_FILE_NAME);
        let json = std::fs::read_to_string(&list).unwrap();
        std::fs::write(&list, json.replace("original", "changed!")).unwrap();
        assert!(folder.open().list().is_empty());
        std::fs::write(&list, json.replace("clip_", "..\\\\..\\\\")).unwrap();
        assert!(folder.open().list().is_empty());
        std::fs::write(&list, "not json").unwrap();
        assert!(folder.open().list().is_empty());
    }
}
