//! What is playing on this PC, and the keys of a keyboard that control it.
//!
//! Windows keeps one list for all players: browsers, Spotify and others. DeskPilot reads the
//! title and artist only while the launcher shows them.

use crate::error::DomainError;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
};
use windows::Storage::Streams::DataReader;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, SendInput,
    VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
};

use super::com::on_com_thread;

const MAX_PICTURE_BYTES: u32 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MusicAction {
    PlayPause,
    Next,
    Previous,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Music {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    /// Windows' ID of the player, such as "Spotify.exe" or the ID of a Store app.
    pub player: String,
    /// Null for live streams and players that don't say.
    pub position_ms: Option<u64>,
    pub length_ms: Option<u64>,
}

fn current_session() -> windows::core::Result<Session> {
    SessionManager::RequestAsync()?.join()?.GetCurrentSession()
}

fn read_current() -> windows::core::Result<Music> {
    let session = current_session()?;
    let media = session.TryGetMediaPropertiesAsync()?.join()?;
    let ms = |ticks: i64| u64::try_from(ticks / 10_000).ok().filter(|ms| *ms > 0);
    let times = session.GetTimelineProperties().ok();
    let length_ms = times.as_ref().and_then(|t| ms(t.EndTime().ok()?.Duration));
    let position_ms = times
        .as_ref()
        .and_then(|t| ms(t.Position().ok()?.Duration))
        .filter(|_| length_ms.is_some());
    Ok(Music {
        player: session.SourceAppUserModelId()?.to_string_lossy(),
        position_ms,
        length_ms,
        title: media.Title()?.to_string_lossy(),
        artist: media.Artist()?.to_string_lossy(),
        playing: session.GetPlaybackInfo()?.PlaybackStatus()? == PlaybackStatus::Playing,
    })
}

/// The song or video that is playing or paused; `None` when no player is open.
pub fn current_music() -> Option<Music> {
    on_com_thread("deskpilot-music", || {
        read_current().map_err(|e| format!("{:#010x}", e.code().0))
    })
    .ok()
    .filter(|music| !music.title.is_empty())
}

/// The cover of the current song, as the player's own PNG or JPEG file.
pub fn music_picture() -> Option<Vec<u8>> {
    on_com_thread("deskpilot-music-picture", || {
        let read = || -> windows::core::Result<Vec<u8>> {
            let media = current_session()?.TryGetMediaPropertiesAsync()?.join()?;
            let stream = media.Thumbnail()?.OpenReadAsync()?.join()?;
            let size = u32::try_from(stream.Size()?)
                .unwrap_or(0)
                .min(MAX_PICTURE_BYTES);
            let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
            let loaded = reader.LoadAsync(size)?.join()?;
            let mut bytes = vec![0; loaded as usize];
            reader.ReadBytes(&mut bytes)?;
            Ok(bytes)
        };
        read().map_err(|e| format!("{:#010x}", e.code().0))
    })
    .ok()
    .filter(|bytes| !bytes.is_empty())
}

/// Asks the player directly. Without one, presses the media key, which wakes some players.
pub fn control_music(action: MusicAction) -> Result<(), DomainError> {
    let asked = on_com_thread("deskpilot-music", move || {
        let ask = || {
            let session = current_session()?;
            match action {
                MusicAction::PlayPause => session.TryTogglePlayPauseAsync(),
                MusicAction::Next => session.TrySkipNextAsync(),
                MusicAction::Previous => session.TrySkipPreviousAsync(),
            }?
            .join()
        };
        ask().map_err(|e| format!("{:#010x}", e.code().0))
    });
    if asked == Ok(true) || press_media_key(action) {
        Ok(())
    } else {
        Err(DomainError::OperationFailed(
            "Windows didn't allow this.".to_string(),
        ))
    }
}

fn press_media_key(action: MusicAction) -> bool {
    let key = match action {
        MusicAction::PlayPause => VK_MEDIA_PLAY_PAUSE,
        MusicAction::Next => VK_MEDIA_NEXT_TRACK,
        MusicAction::Previous => VK_MEDIA_PREV_TRACK,
    };
    let input = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                wScan: 0,
                dwFlags: KEYEVENTF_EXTENDEDKEY | flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let keys = [input(0), input(KEYEVENTF_KEYUP)];
    // SAFETY: `keys` holds two initialized keyboard inputs of the given size.
    unsafe { SendInput(2, keys.as_ptr(), size_of::<INPUT>() as i32) == 2 }
}
