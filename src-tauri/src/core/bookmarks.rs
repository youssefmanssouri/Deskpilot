//! Browser bookmarks for the quick launcher.
//!
//! - Read from the files browsers keep on this PC: `Bookmarks` of Chromium browsers and the
//!   newest daily backup of Firefox, whose live database is locked while it runs.
//! - They stay in memory and are read again when a file changes. Nothing is written or sent.
//! - The page gets names, folders and opaque IDs. Only a web address that was returned by a
//!   search can be opened.

use crate::core::file_search::{fold, match_rank};
use crate::error::DomainError;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

const MAX_BOOKMARKS: usize = 30_000;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 200;
const MAX_URL_CHARS: usize = 2000;
const MAX_DEPTH: usize = 32;
const MIN_QUERY_CHARS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BookmarkFormat {
    Chromium,
    Firefox,
}

/// A bookmark file of one browser profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookmarkFile {
    pub browser: &'static str,
    pub format: BookmarkFormat,
    pub path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Bookmark {
    name: String,
    folded: String,
    url: String,
    /// "Google Chrome › Cooking"
    place: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkDto {
    pub id: String,
    pub name: String,
    pub place: String,
}

type Stamp = Vec<(PathBuf, Option<SystemTime>)>;

#[derive(Default)]
struct State {
    stamp: Stamp,
    /// Goes up when the list changes, so an ID never leads to another bookmark.
    version: u32,
    list: Vec<Bookmark>,
}

#[derive(Default)]
pub struct BookmarkStore(Mutex<State>);

impl BookmarkStore {
    /// Reads the files again if one of them changed.
    pub fn refresh(&self, files: &[BookmarkFile]) {
        let stamp: Stamp = files
            .iter()
            .map(|f| {
                let modified = std::fs::metadata(&f.path).and_then(|m| m.modified()).ok();
                (f.path.clone(), modified)
            })
            .collect();
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if state.stamp == stamp {
            return;
        }
        let mut list: Vec<Bookmark> = Vec::new();
        for file in files {
            for found in read_file(file).unwrap_or_default() {
                // Browsers copy each other's bookmarks.
                let known = list
                    .iter()
                    .any(|b| b.url == found.url && b.folded == found.folded);
                if !known && list.len() < MAX_BOOKMARKS {
                    list.push(found);
                }
            }
        }
        state.list = list;
        state.stamp = stamp;
        state.version += 1;
    }

    pub fn forget(&self) {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.list.clear();
        state.stamp.clear();
        state.version += 1;
    }

    /// Every typed word must be in the name, its folder or the site's address.
    pub fn search(&self, query: &str, limit: usize) -> Vec<BookmarkDto> {
        let query = fold(query.trim());
        if query.chars().count() < MIN_QUERY_CHARS {
            return Vec::new();
        }
        let words: Vec<&str> = query.split_whitespace().collect();
        let state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let mut found: Vec<(u8, usize)> = state
            .list
            .iter()
            .enumerate()
            .filter_map(|(index, b)| {
                if words.iter().all(|w| b.folded.contains(w)) {
                    return Some((match_rank(&b.folded, &query), index));
                }
                let host = host_of(&b.url);
                words
                    .iter()
                    .all(|w| b.folded.contains(w) || (w.len() > 2 && host.contains(w)))
                    .then_some((3, index))
            })
            .collect();
        found.sort_unstable();
        found
            .into_iter()
            .take(limit)
            .map(|(_, index)| BookmarkDto {
                id: format!("mark_{}_{index}", state.version),
                name: state.list[index].name.clone(),
                place: state.list[index].place.clone(),
            })
            .collect()
    }

    /// The web address behind a search result.
    pub fn resolve(&self, id: &str) -> Result<String, DomainError> {
        let state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let index = id
            .strip_prefix("mark_")
            .and_then(|rest| rest.split_once('_'))
            .filter(|(version, _)| *version == state.version.to_string())
            .and_then(|(_, index)| index.parse::<usize>().ok());
        index
            .and_then(|i| state.list.get(i))
            .map(|b| b.url.clone())
            .ok_or_else(|| {
                DomainError::NotFound("This item is no longer there. Search again.".to_string())
            })
    }
}

fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    host.strip_prefix("www.").unwrap_or(host)
}

fn read_file(file: &BookmarkFile) -> Option<Vec<Bookmark>> {
    if std::fs::metadata(&file.path).ok()?.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(&file.path).ok()?;
    match file.format {
        BookmarkFormat::Chromium => parse_chromium(&bytes, file.browser),
        BookmarkFormat::Firefox => parse_firefox(&unpack_mozilla(&bytes)?, file.browser),
    }
}

/// Web pages only: a bookmark can also be a script or a file.
fn bookmark(name: Option<&Value>, url: &str, place: &str) -> Option<Bookmark> {
    let lower = url.get(..8.min(url.len()))?.to_ascii_lowercase();
    let is_web = lower.starts_with("https://") || lower.starts_with("http://");
    if !is_web
        || url.len() > MAX_URL_CHARS
        || url.contains(|c: char| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let name: String = name
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect();
    // Some people keep only the icon in their toolbar.
    let name = match name.trim() {
        "" => host_of(url).to_string(),
        name => name.to_string(),
    };
    Some(Bookmark {
        folded: fold(&name),
        name,
        url: url.to_string(),
        place: place.to_string(),
    })
}

fn sub_place(place: &str, folder: Option<&Value>) -> String {
    match folder.and_then(Value::as_str).map(str::trim) {
        Some(name) if !name.is_empty() => {
            let name: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
            format!("{place} › {name}")
        }
        _ => place.to_string(),
    }
}

fn parse_chromium(json: &[u8], browser: &str) -> Option<Vec<Bookmark>> {
    let file: Value = serde_json::from_slice(json).ok()?;
    let mut found = Vec::new();
    // The names of the top folders ("Bookmarks bar") say little, so they are left out.
    for root in file.get("roots")?.as_object()?.values() {
        walk_chromium(root, browser, 0, &mut found);
    }
    Some(found)
}

fn walk_chromium(folder: &Value, place: &str, depth: usize, found: &mut Vec<Bookmark>) {
    let children = folder.get("children").and_then(Value::as_array);
    for child in children.into_iter().flatten() {
        if let Some(url) = child.get("url").and_then(Value::as_str) {
            found.extend(bookmark(child.get("name"), url, place));
        } else if depth < MAX_DEPTH {
            let place = sub_place(place, child.get("name"));
            walk_chromium(child, &place, depth + 1, found);
        }
    }
}

fn parse_firefox(json: &[u8], browser: &str) -> Option<Vec<Bookmark>> {
    let file: Value = serde_json::from_slice(json).ok()?;
    let mut found = Vec::new();
    for root in file.get("children")?.as_array()? {
        // Tags list the same pages again.
        if root.get("root").and_then(Value::as_str) != Some("tagsFolder") {
            walk_firefox(root, browser, 0, &mut found);
        }
    }
    Some(found)
}

fn walk_firefox(folder: &Value, place: &str, depth: usize, found: &mut Vec<Bookmark>) {
    let children = folder.get("children").and_then(Value::as_array);
    for child in children.into_iter().flatten() {
        if let Some(url) = child.get("uri").and_then(Value::as_str) {
            found.extend(bookmark(child.get("title"), url, place));
        } else if depth < MAX_DEPTH {
            let place = sub_place(place, child.get("title"));
            walk_firefox(child, &place, depth + 1, found);
        }
    }
}

/// Unpacks Firefox's `jsonlz4` files: a short header, then one LZ4 block.
fn unpack_mozilla(bytes: &[u8]) -> Option<Vec<u8>> {
    let rest = bytes.strip_prefix(b"mozLz40\0")?;
    let size = u32::from_le_bytes(rest.get(..4)?.try_into().ok()?) as usize;
    if size as u64 > MAX_FILE_BYTES {
        return None;
    }
    unpack_lz4(&rest[4..], size)
}

/// Decodes an LZ4 block of `size` unpacked bytes. `None` for anything that doesn't fit exactly.
fn unpack_lz4(input: &[u8], size: usize) -> Option<Vec<u8>> {
    let mut bytes = input.iter().copied();
    let mut out: Vec<u8> = Vec::with_capacity(size);
    let length = |start: u8, bytes: &mut dyn Iterator<Item = u8>| -> Option<usize> {
        let mut total = usize::from(start);
        if start == 15 {
            loop {
                let more = bytes.next()?;
                total += usize::from(more);
                if total > size {
                    return None;
                }
                if more != 255 {
                    break;
                }
            }
        }
        Some(total)
    };
    while let Some(token) = bytes.next() {
        let literals = length(token >> 4, &mut bytes)?;
        for _ in 0..literals {
            out.push(bytes.next()?);
        }
        if out.len() > size {
            return None;
        }
        // The last part has no copy.
        let Some(low) = bytes.next() else { break };
        let offset = usize::from(u16::from_le_bytes([low, bytes.next()?]));
        let copied = length(token & 15, &mut bytes)? + 4;
        if offset == 0 || offset > out.len() || out.len() + copied > size {
            return None;
        }
        for _ in 0..copied {
            out.push(out[out.len() - offset]);
        }
    }
    (out.len() == size).then_some(out)
}

const CHROMIUM: &[(&str, &str)] = &[
    ("Google Chrome", "Google/Chrome/User Data"),
    ("Microsoft Edge", "Microsoft/Edge/User Data"),
    ("Brave", "BraveSoftware/Brave-Browser/User Data"),
    ("Vivaldi", "Vivaldi/User Data"),
];

/// The bookmark files of the browsers used on this PC.
pub fn find_bookmark_files(local: &Path, roaming: &Path) -> Vec<BookmarkFile> {
    let folders = |path: PathBuf| {
        let mut list: Vec<PathBuf> = std::fs::read_dir(path)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .collect();
        list.sort();
        list
    };
    let mut found = Vec::new();
    for (browser, folder) in CHROMIUM {
        for profile in folders(local.join(folder)) {
            let name = profile.file_name().unwrap_or_default().to_string_lossy();
            let path = profile.join("Bookmarks");
            if (name == "Default" || name.starts_with("Profile ")) && path.is_file() {
                found.push(BookmarkFile {
                    browser,
                    format: BookmarkFormat::Chromium,
                    path,
                });
            }
        }
    }
    for profile in folders(roaming.join("Mozilla/Firefox/Profiles")) {
        // Named after their day, so the last one is the newest.
        let newest = folders(profile.join("bookmarkbackups"))
            .into_iter()
            .rfind(|p| p.extension().is_some_and(|e| e == "jsonlz4"));
        found.extend(newest.map(|path| BookmarkFile {
            browser: "Firefox",
            format: BookmarkFormat::Firefox,
            path,
        }));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Literals only, which every LZ4 reader accepts.
    fn pack(data: &[u8]) -> Vec<u8> {
        let mut out = b"mozLz40\0".to_vec();
        out.extend((data.len() as u32).to_le_bytes());
        if data.len() < 15 {
            out.push((data.len() as u8) << 4);
        } else {
            out.push(0xF0);
            let mut left = data.len() - 15;
            while left >= 255 {
                out.push(255);
                left -= 255;
            }
            out.push(left as u8);
        }
        out.extend(data);
        out
    }

    #[test]
    fn finds_searches_and_opens_bookmarks_of_every_browser() {
        let dir = std::env::temp_dir().join(format!("deskpilot-bookmarks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (local, roaming) = (dir.join("Local"), dir.join("Roaming"));
        let chrome = local.join("Google/Chrome/User Data/Default");
        let other = local.join("Google/Chrome/User Data/Crashpad");
        let firefox = roaming.join("Mozilla/Firefox/Profiles/a.default/bookmarkbackups");
        for folder in [&chrome, &other, &firefox] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let bookmarks = json!({ "roots": {
            "bookmark_bar": { "children": [
                { "name": "Cooking", "type": "folder", "children": [
                    { "name": "Grandma’s Crème recipe", "url": "https://food.example/bread" }
                ]},
                { "name": "Script", "url": "javascript:alert(1)" },
                { "name": "", "url": "https://www.news.example/today" }
            ]},
            "sync_transaction_version": "1"
        }});
        std::fs::write(chrome.join("Bookmarks"), bookmarks.to_string()).unwrap();
        std::fs::write(other.join("Bookmarks"), "{}").unwrap();
        let backup = json!({ "children": [
            { "root": "bookmarksMenuFolder", "title": "menu", "children": [
                { "title": "Food", "children": [
                    { "title": "30 quick recipes", "uri": "https://quick.example/" },
                    { "title": "Local", "uri": "file:///c:/a.txt" }
                ]}
            ]},
            { "root": "tagsFolder", "children": [
                { "title": "x", "children": [ { "title": "30 recipes", "uri": "https://t.example/" } ] }
            ]}
        ]});
        std::fs::write(firefox.join("bookmarks-2026-01-01_1.jsonlz4"), b"old").unwrap();
        std::fs::write(
            firefox.join("bookmarks-2026-12-01_2.jsonlz4"),
            pack(backup.to_string().as_bytes()),
        )
        .unwrap();

        let files = find_bookmark_files(&local, &roaming);
        assert_eq!(files.len(), 2);
        let store = BookmarkStore::default();
        store.refresh(&files);
        let found = store.search("recipe", 5);
        let shown: Vec<_> = found
            .iter()
            .map(|b| (b.name.as_str(), b.place.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("Grandma’s Crème recipe", "Google Chrome › Cooking"),
                ("30 quick recipes", "Firefox › Food"),
            ]
        );
        assert_eq!(
            store.resolve(&found[0].id).unwrap(),
            "https://food.example/bread"
        );
        assert_eq!(store.search("creme", 5).len(), 1);
        assert_eq!(store.search("news", 5)[0].name, "news.example");
        assert!(store.search("script", 5).is_empty());

        store.forget();
        assert!(store.search("recipe", 5).is_empty());
        assert!(store.resolve(&found[0].id).is_err());
        for id in ["", "mark_", "mark_1_x", "mark_9_0"] {
            assert!(store.resolve(id).is_err());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unpacks_copies_and_refuses_damaged_files() {
        // "abcd" then a copy of 8 bytes from 4 back, then "!".
        let packed = [0x44, b'a', b'b', b'c', b'd', 4, 0, 0x10, b'!'];
        assert_eq!(unpack_lz4(&packed, 13).unwrap(), b"abcdabcdabcd!");
        for (bytes, size) in [
            (&packed[..], 12),
            (&packed[..], 14),
            (&packed[..3], 13),
            (&[0x44, b'a', b'b', b'c', b'd', 9, 0, 0x10, b'!'][..], 13),
            (&[0xF0, 255, 255, 255][..], 100),
        ] {
            assert!(unpack_lz4(bytes, size).is_none());
        }
        assert!(unpack_mozilla(b"mozLz40\0\xff\xff\xff\xff").is_none());
        assert!(unpack_mozilla(b"other").is_none());
    }
}
