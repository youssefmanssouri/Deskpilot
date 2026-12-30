//! Browser bookmarks in the quick launcher. The page never gets an address.

use crate::commands::launcher_tools::switched_off;
use crate::commands::settings::{SettingsDto, notify};
use crate::core::bookmarks::{BookmarkDto, BookmarkStore, find_bookmark_files};
use crate::core::settings::SettingsStore;
use crate::error::IpcErrorDto;
use tauri::{AppHandle, Manager, Runtime, State};

const MAX_RESULTS: usize = 5;

/// Reads the bookmarks again if they changed. Called when the launcher opens.
#[tauri::command(async)]
pub fn refresh_bookmarks<R: Runtime>(app: AppHandle<R>) -> Result<(), IpcErrorDto> {
    let bookmarks = app.state::<BookmarkStore>();
    if !app.state::<SettingsStore>().get()?.bookmarks {
        bookmarks.forget();
        return Ok(());
    }
    if let (Ok(local), Ok(roaming)) = (app.path().local_data_dir(), app.path().data_dir()) {
        bookmarks.refresh(&find_bookmark_files(&local, &roaming));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn search_bookmarks(
    settings: State<'_, SettingsStore>,
    bookmarks: State<'_, BookmarkStore>,
    query: String,
) -> Result<Vec<BookmarkDto>, IpcErrorDto> {
    if !settings.get()?.bookmarks {
        return Ok(Vec::new());
    }
    Ok(bookmarks.search(&query, MAX_RESULTS))
}

/// Opens a bookmark that a search returned, in the default browser.
#[tauri::command(async)]
pub fn open_bookmark(
    settings: State<'_, SettingsStore>,
    bookmarks: State<'_, BookmarkStore>,
    id: String,
) -> Result<(), IpcErrorDto> {
    if !settings.get()?.bookmarks {
        return Err(switched_off().into());
    }
    Ok(crate::platform::open_web_page(&bookmarks.resolve(&id)?)?)
}

#[tauri::command]
pub fn set_bookmarks<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<SettingsDto, IpcErrorDto> {
    app.state::<SettingsStore>()
        .update(|s| s.bookmarks = enabled)?;
    if !enabled {
        app.state::<BookmarkStore>().forget();
    }
    notify(&app)
}
