//! Watching the Windows clipboard, writing to it, and pasting into another window.
//!
//! The clipboard is read only while clipboard history is on. Copies that the program marked as
//! private (as password managers do) are never read.

use crate::core::clipboard_history::{ClipContent, MAX_PICTURE_BYTES, MAX_TEXT_BYTES, Picture};
use crate::error::DomainError;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;
use windows_sys::Win32::Foundation::{GlobalFree, HGLOBAL, HWND};
use windows_sys::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData,
    GetClipboardOwner, GetClipboardSequenceNumber, GetOpenClipboardWindow,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
    RemoveClipboardFormatListener, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
    VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT, VK_V,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GUITHREADINFO, GetForegroundWindow, GetGUIThreadInfo,
    GetMessageW, GetWindowThreadProcessId, HWND_MESSAGE, IsWindow, KillTimer, MSG,
    PostThreadMessageW, SetForegroundWindow, SetTimer, WM_CLIPBOARDUPDATE, WM_QUIT, WM_TIMER,
};
use windows_sys::core::{PCWSTR, w};

use super::app_windows::program_path;

/// Standard clipboard formats (documented constants).
const CF_DIB: u32 = 8;
const CF_UNICODETEXT: u32 = 13;
const CF_HDROP: u32 = 15;

/// Another program may be using the clipboard for a moment.
const OPEN_ATTEMPTS: u32 = 15;
const OPEN_RETRY_DELAY: Duration = Duration::from_millis(20);

/// How long the clipboard must be quiet before it is read. Many programs copy in two steps, and
/// opening the clipboard between them makes their copy fail.
const SETTLE_MS: u32 = 150;
const SETTLE_TIMER: usize = 1;

/// Something another program copied.
pub struct CopiedItem {
    pub content: ClipContent,
    /// Full path of the program that owns the copy, when Windows tells.
    pub owner: Option<String>,
    /// Full path of the program the user was in.
    pub foreground: Option<String>,
}

/// Calls a function for every copy until it is dropped.
pub struct ClipboardWatcher {
    thread_id: u32,
}

impl ClipboardWatcher {
    pub fn start(on_copy: impl Fn(CopiedItem) + Send + 'static) -> Result<Self, DomainError> {
        let (started, wait_for_start) = mpsc::channel();
        let failed =
            || DomainError::OperationFailed("Windows didn't let DeskPilot see copies.".to_string());
        std::thread::Builder::new()
            .name("deskpilot-clipboard".to_string())
            .spawn(move || watch(&started, on_copy))
            .map_err(|_| failed())?;
        match wait_for_start.recv() {
            Ok(Some(thread_id)) => Ok(Self { thread_id }),
            _ => Err(failed()),
        }
    }
}

impl Drop for ClipboardWatcher {
    fn drop(&mut self) {
        // SAFETY: ends the message loop of the watcher's own thread, which was running when the
        // ID was reported and only ends because of this message.
        unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
    }
}

fn watch(started: &mpsc::Sender<Option<u32>>, on_copy: impl Fn(CopiedItem)) {
    // SAFETY: a message-only window of a system class, created, used and destroyed on this
    // thread. WM_CLIPBOARDUPDATE is posted, so it arrives through GetMessageW.
    unsafe {
        let window = CreateWindowExW(
            0,
            w!("STATIC"),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        if window.is_null() || AddClipboardFormatListener(window) == 0 {
            let _ = started.send(None);
            if !window.is_null() {
                DestroyWindow(window);
            }
            return;
        }
        let _ = started.send(Some(GetCurrentThreadId()));
        let mut waiting: Option<Source> = None;
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            match message.message {
                WM_CLIPBOARDUPDATE => {
                    waiting = Some(Source::now(waiting.as_ref()));
                    // Starting it again restarts the wait.
                    SetTimer(window, SETTLE_TIMER, SETTLE_MS, None);
                }
                WM_TIMER => {
                    KillTimer(window, SETTLE_TIMER);
                    let Some(source) = waiting.take() else {
                        continue;
                    };
                    match read_copy(window, source) {
                        Read::Item(item) => on_copy(item),
                        Read::Nothing => {}
                        Read::Changed => {
                            waiting = Some(Source::now(None));
                            SetTimer(window, SETTLE_TIMER, SETTLE_MS, None);
                        }
                    }
                }
                _ => {}
            }
        }
        RemoveClipboardFormatListener(window);
        DestroyWindow(window);
    }
}

/// Where the copy on the clipboard came from, noted when Windows reports it.
struct Source {
    /// DeskPilot itself copied it, by pasting from the history.
    ours: bool,
    /// Full paths. Read at once: the program may close before the copy is read.
    owner: Option<String>,
    foreground: Option<String>,
    sequence: u32,
}

impl Source {
    /// `earlier` is the report just before this one, when it has not been read yet. Programs
    /// often copy in two steps and may be gone after the second.
    fn now(earlier: Option<&Self>) -> Self {
        // SAFETY: plain queries.
        let (owner, front, sequence, own_id) = unsafe {
            (
                GetClipboardOwner(),
                GetForegroundWindow(),
                GetClipboardSequenceNumber(),
                GetCurrentProcessId(),
            )
        };
        let owner = process_of(owner);
        Self {
            ours: owner == Some(own_id),
            owner: match owner {
                Some(id) => program_path(id),
                None => earlier.and_then(|source| source.owner.clone()),
            },
            foreground: process_of(front).and_then(program_path),
            sequence,
        }
    }
}

enum Read {
    Item(CopiedItem),
    Nothing,
    /// Something else was copied in the meantime, maybe by another program.
    Changed,
}

/// Closes the clipboard when dropped.
struct OpenedClipboard;

impl OpenedClipboard {
    fn open(window: HWND) -> Option<Self> {
        for attempt in 0..OPEN_ATTEMPTS {
            if attempt > 0 {
                std::thread::sleep(OPEN_RETRY_DELAY);
            }
            // SAFETY: `window` belongs to this process; a success is balanced on drop.
            if unsafe { OpenClipboard(window) } != 0 {
                return Some(Self);
            }
        }
        None
    }
}

impl Drop for OpenedClipboard {
    fn drop(&mut self) {
        // SAFETY: balances the successful OpenClipboard on this thread.
        unsafe { CloseClipboard() };
    }
}

fn has_format(format: u32) -> bool {
    // SAFETY: a plain query.
    unsafe { IsClipboardFormatAvailable(format) != 0 }
}

fn named_format(name: PCWSTR) -> u32 {
    // SAFETY: callers pass NUL-terminated literals.
    unsafe { RegisterClipboardFormatW(name) }
}

/// Copies the bytes of a clipboard format. Data larger than `limit` gives `None`.
fn read_format(_open: &OpenedClipboard, format: u32, limit: usize) -> Option<Vec<u8>> {
    // SAFETY: the clipboard is open, so its handle stays valid; it is locked while exactly
    // GlobalSize bytes are copied, and it still belongs to the clipboard afterwards.
    unsafe {
        let handle: HGLOBAL = GetClipboardData(format);
        if handle.is_null() {
            return None;
        }
        let size = GlobalSize(handle);
        if size == 0 || size > limit {
            return None;
        }
        let data = GlobalLock(handle);
        if data.is_null() {
            return None;
        }
        let bytes = std::slice::from_raw_parts(data.cast::<u8>(), size).to_vec();
        GlobalUnlock(handle);
        Some(bytes)
    }
}

/// True when the program asked history tools not to remember this copy. These are the names
/// Windows and password managers use for that.
fn is_private(open: &OpenedClipboard) -> bool {
    if has_format(named_format(w!(
        "ExcludeClipboardContentFromMonitorProcessing"
    ))) || has_format(named_format(w!("Clipboard Viewer Ignore")))
    {
        return true;
    }
    let allowed = named_format(w!("CanIncludeInClipboardHistory"));
    // A number: 0 means no. Unreadable is treated as no.
    has_format(allowed)
        && !read_format(open, allowed, 64)
            .is_some_and(|value| value.iter().take(4).any(|byte| *byte != 0))
}

fn read_copy(window: HWND, source: Source) -> Read {
    if source.ours {
        return Read::Nothing;
    }
    let Some(open) = OpenedClipboard::open(window) else {
        return Read::Nothing;
    };
    // SAFETY: a plain query. Nobody else can change the clipboard while it is open.
    if unsafe { GetClipboardSequenceNumber() } != source.sequence {
        return Read::Changed;
    }
    if is_private(&open) {
        return Read::Nothing;
    }
    let Some(content) = read_content(&open) else {
        return Read::Nothing;
    };
    drop(open);
    Read::Item(CopiedItem {
        content,
        owner: source.owner,
        foreground: source.foreground,
    })
}

/// Text when there is any, since programs often add a picture of the same text.
fn read_content(open: &OpenedClipboard) -> Option<ClipContent> {
    if has_format(CF_UNICODETEXT) {
        let bytes = read_format(open, CF_UNICODETEXT, 2 * MAX_TEXT_BYTES + 2)?;
        return Some(ClipContent::Text(decode_text(&bytes)));
    }
    if has_format(CF_DIB) {
        // Windows may round the size up a little.
        let bytes = read_format(open, CF_DIB, MAX_PICTURE_BYTES + 4096)?;
        return Picture::from_dib(bytes).map(ClipContent::Picture);
    }
    None
}

/// UTF-16 text up to its terminating zero.
fn decode_text(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .take_while(|unit| *unit != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

fn encode_text(text: &str) -> Vec<u8> {
    text.encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(u16::to_le_bytes)
        .collect()
}

fn process_of(window: HWND) -> Option<u32> {
    if window.is_null() {
        return None;
    }
    let mut process_id = 0;
    // SAFETY: a window that is gone leaves the ID at zero.
    unsafe { GetWindowThreadProcessId(window, &mut process_id) };
    (process_id != 0).then_some(process_id)
}

/// Puts `content` on the clipboard. `window` is one of DeskPilot's windows, which becomes the
/// owner of the copy.
pub fn write_clipboard(window: usize, content: &ClipContent) -> Result<(), DomainError> {
    let format = match content {
        ClipContent::Text(text) => (CF_UNICODETEXT, encode_text(text)),
        ClipContent::Picture(picture) => (CF_DIB, picture.dib().to_vec()),
    };
    write_formats(window, vec![format])
}

/// Copies a text that clipboard histories, Windows' own included, must not remember.
pub fn write_private_text(window: usize, text: &str) -> Result<(), DomainError> {
    let excluded = named_format(w!("ExcludeClipboardContentFromMonitorProcessing"));
    write_formats(
        window,
        // The marker comes first, so the text is never there without it.
        vec![(excluded, vec![0; 4]), (CF_UNICODETEXT, encode_text(text))],
    )
}

/// Copies a picture, for apps that take PNG files and for those that only know bitmaps.
pub fn write_picture(
    window: usize,
    png: Vec<u8>,
    picture: &crate::core::pictures::Picture,
) -> Result<(), DomainError> {
    write_formats(
        window,
        vec![(named_format(w!("PNG")), png), (CF_DIB, picture.dib())],
    )
}

/// Copies a file or folder, to be pasted in File Explorer or an email.
pub fn write_file(window: usize, path: &Path) -> Result<(), DomainError> {
    write_formats(window, vec![(CF_HDROP, encode_file(path))])
}

/// A `DROPFILES` header (its size, no drop point, wide characters) and a list of one path.
fn encode_file(path: &Path) -> Vec<u8> {
    let header: [u32; 5] = [20, 0, 0, 0, 1];
    let mut bytes: Vec<u8> = header.iter().flat_map(|v| v.to_le_bytes()).collect();
    let units = path.as_os_str().encode_wide().chain([0, 0]);
    bytes.extend(units.flat_map(u16::to_le_bytes));
    bytes
}

/// The text on the clipboard right now, unless its program marked it as private.
pub fn read_clipboard_text(window: usize) -> Option<String> {
    let open = OpenedClipboard::open(window as HWND)?;
    if is_private(&open) || !has_format(CF_UNICODETEXT) {
        return None;
    }
    read_format(&open, CF_UNICODETEXT, 2 * MAX_TEXT_BYTES + 2).map(|bytes| decode_text(&bytes))
}

fn write_formats(window: usize, formats: Vec<(u32, Vec<u8>)>) -> Result<(), DomainError> {
    let failed = || {
        DomainError::OperationFailed(
            "The clipboard is in use by another app. Try again.".to_string(),
        )
    };
    let _open = OpenedClipboard::open(window as HWND).ok_or_else(failed)?;
    // SAFETY: the clipboard is open.
    if unsafe { EmptyClipboard() } == 0 {
        return Err(failed());
    }
    for (format, bytes) in formats {
        // SAFETY: the new memory block is filled while locked and is owned by the clipboard once
        // SetClipboardData succeeds; otherwise it is freed here.
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if handle.is_null() {
                return Err(failed());
            }
            let data = GlobalLock(handle);
            if data.is_null() {
                GlobalFree(handle);
                return Err(failed());
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), data.cast::<u8>(), bytes.len());
            GlobalUnlock(handle);
            if SetClipboardData(format, handle).is_null() {
                GlobalFree(handle);
                return Err(failed());
            }
        }
    }
    Ok(())
}

/// The window the user is in, as a number that can be stored.
pub fn foreground_window() -> usize {
    // SAFETY: a plain query.
    unsafe { GetForegroundWindow() as usize }
}

/// True when the program of `window` has chosen which part of it gets the keys.
fn has_typing_focus(window: HWND) -> bool {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: read-only queries; the struct has its size set and lives through the call.
    unsafe {
        let thread = GetWindowThreadProcessId(window, std::ptr::null_mut());
        thread != 0 && GetGUIThreadInfo(thread, &mut info) != 0 && !info.hwndFocus.is_null()
    }
}

fn is_clipboard_free() -> bool {
    // SAFETY: a plain query.
    unsafe { GetOpenClipboardWindow().is_null() }
}

/// Brings `window` to the front, runs `hide_launcher`, and presses Ctrl+V. Returns false when
/// the window is gone or did not come to the front: nothing is typed into another window then.
pub fn paste_into(window: usize, hide_launcher: impl FnOnce()) -> bool {
    let target = window as HWND;
    // SAFETY: plain window-manager requests; an invalid handle only makes them fail. The
    // launcher is in front when this is called, so Windows lets it pass the focus on.
    let exists = unsafe { IsWindow(target) != 0 };
    if exists {
        unsafe { SetForegroundWindow(target) };
    }
    hide_launcher();
    let wait_until = |ready: &dyn Fn() -> bool| {
        (0..40).any(|_| {
            ready() || {
                std::thread::sleep(Duration::from_millis(25));
                false
            }
        })
    };
    if !exists || !wait_until(&|| foreground_window() == window) {
        return false;
    }
    // A Shift, Alt or Windows key that is still held would turn Ctrl+V into something else.
    let released = wait_until(&|| {
        [VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
            .iter()
            // SAFETY: a plain query. The top bit means the key is down.
            .all(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } >= 0)
    });
    if !released {
        return false;
    }
    // Lets the window finish taking the focus, and programs that look at every new copy finish
    // reading it. Ctrl+V does nothing at all while one of them has the clipboard open.
    std::thread::sleep(Duration::from_millis(80));
    wait_until(&|| has_typing_focus(target) && is_clipboard_free());
    foreground_window() == window
        && press_keys(&[
            (VK_CONTROL, false),
            (VK_V, false),
            (VK_V, true),
            (VK_CONTROL, true),
        ])
}

/// Sends key presses, as (key, released) pairs, to the window in front.
pub(super) fn press_keys(keys: &[(VIRTUAL_KEY, bool)]) -> bool {
    let inputs: Vec<INPUT> = keys
        .iter()
        .map(|(key, released)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: *key,
                    wScan: 0,
                    dwFlags: if *released { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        })
        .collect();
    let count = u32::try_from(inputs.len()).unwrap_or(0);
    // SAFETY: `inputs` holds `count` initialized keyboard inputs of the given size.
    unsafe { SendInput(count, inputs.as_ptr(), size_of::<INPUT>() as i32) == count }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_round_trips_and_stops_at_the_terminator() {
        for text in ["", "plain", "é😀\r\nline"] {
            assert_eq!(decode_text(&encode_text(text)), text);
        }
        let mut longer = encode_text("ab");
        longer.extend([b'x', 0, b'y']);
        assert_eq!(decode_text(&longer), "ab");
    }

    #[test]
    fn a_copied_file_is_a_list_with_one_path() {
        let bytes = encode_file(Path::new(r"C:\é.txt"));
        assert_eq!(bytes[..4], 20u32.to_le_bytes());
        assert_eq!(bytes[16..20], 1u32.to_le_bytes());
        assert_eq!(decode_text(&bytes[20..]), r"C:\é.txt");
        assert!(bytes.ends_with(&[0; 4]));
    }

    #[test]
    fn the_watcher_starts_and_stops() {
        for _ in 0..3 {
            assert!(ClipboardWatcher::start(|_| {}).is_ok());
        }
    }

    #[test]
    fn nothing_is_pasted_into_a_window_that_is_gone() {
        let mut hidden = false;
        assert!(!paste_into(0, || hidden = true));
        assert!(hidden);
    }
}
