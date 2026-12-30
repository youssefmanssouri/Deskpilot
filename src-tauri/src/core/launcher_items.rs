//! What the user saved for the quick launcher: texts to paste, workspaces, websites, notes and
//! reminders.
//!
//! - One JSON file in DeskPilot's local app-data folder; nothing leaves the PC.
//! - The page works with IDs. An app of a workspace is a catalog ID; the path of a folder stays
//!   here, and only a folder the user picked in Windows' own dialog can be added.
//! - The file is treated as untrusted on load: invalid entries are dropped.
//! - No Tauri or Windows dependencies, so it is unit-testable on any platform.

use crate::core::app_preferences::normalize_alias;
use crate::core::launch_history::sanitize_display_name;
use crate::core::persistence::write_atomic;
use crate::core::web_search::{clean_site_url, site_url};
use crate::error::DomainError;
use crate::security::InputGuard;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// File name inside the local app-data directory.
pub const LAUNCHER_ITEMS_FILE_NAME: &str = "launcher-items.json";

const MAX_SNIPPETS: usize = 100;
const MAX_WORKSPACES: usize = 30;
const MAX_WORKSPACE_ITEMS: usize = 12;
const MAX_NOTES: usize = 200;
const MAX_SITES: usize = 100;
const MAX_REMINDERS: usize = 100;
/// Reminders can be set for up to five years ahead.
const MAX_AHEAD_MS: u64 = 5 * 366 * 24 * 60 * 60 * 1000;
const MAX_SNIPPET_CHARS: usize = 5000;
const MAX_NOTE_CHARS: usize = 1000;
/// Folders picked but not saved yet; only guards against unbounded growth.
const MAX_PICKED_FOLDERS: usize = 50;
const FORMAT_VERSION: u32 = 1;

/// A text to paste, found by its word or name.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: String,
    pub word: String,
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub text: String,
    pub created_at_ms: u64,
}

/// A website found by its word. `url` can hold `{words}` where the words typed after it go.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub id: String,
    pub word: String,
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Never,
    Daily,
    Weekly,
}

impl Repeat {
    /// Days until the next time, or `None` for a reminder that rings once.
    pub fn days(self) -> Option<u16> {
        match self {
            Self::Never => None,
            Self::Daily => Some(1),
            Self::Weekly => Some(7),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    pub text: String,
    pub due_at_ms: u64,
    #[serde(default)]
    pub repeat: Repeat,
}

/// Something a workspace opens.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceItem {
    App {
        id: String,
        name: String,
    },
    Folder {
        id: String,
        name: String,
        path: PathBuf,
    },
}

impl WorkspaceItem {
    /// A folder the user picked. The name is what File Explorer shows.
    pub fn folder(path: PathBuf) -> Self {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        Self::Folder {
            id: folder_id(&path),
            name,
            path,
        }
    }

    fn id(&self) -> &str {
        match self {
            Self::App { id, .. } | Self::Folder { id, .. } => id,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub word: String,
    pub name: String,
    pub items: Vec<WorkspaceItem>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LauncherItems {
    pub snippets: Vec<Snippet>,
    pub workspaces: Vec<Workspace>,
    pub notes: Vec<Note>,
    pub sites: Vec<Site>,
    /// The next one first.
    pub reminders: Vec<Reminder>,
}

#[derive(Serialize)]
struct ItemsFile<'a> {
    version: u32,
    items: &'a LauncherItems,
}

fn folder_id(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().to_lowercase().as_bytes());
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("fold_{hex}")
}

fn invalid(message: &str) -> DomainError {
    DomainError::InvalidInput(message.to_string())
}

fn gone() -> DomainError {
    DomainError::NotFound("This is no longer saved.".to_string())
}

fn clean_name(name: &str) -> Result<String, DomainError> {
    sanitize_display_name(name).ok_or_else(|| invalid("Add a name."))
}

/// Keeps line breaks and tabs, drops other control characters.
fn clean_text(text: &str, max_chars: usize) -> Result<String, DomainError> {
    let clean: String = text
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
        .collect();
    if clean.trim().is_empty() {
        return Err(invalid("Add some text."));
    }
    if clean.chars().count() > max_chars {
        return Err(DomainError::InvalidInput(format!(
            "This text is too long. The limit is {max_chars} characters."
        )));
    }
    Ok(clean)
}

/// The word that finds an item. A word leads to one thing only.
fn clean_word(items: &LauncherItems, own_id: &str, word: &str) -> Result<String, DomainError> {
    let word = normalize_alias(word)
        .map_err(|_| invalid("Use 1 to 20 letters or digits, without spaces, as the word."))?;
    let taken = items
        .snippets
        .iter()
        .map(|s| (&s.id, &s.word, &s.name))
        .chain(items.workspaces.iter().map(|w| (&w.id, &w.word, &w.name)))
        .chain(items.sites.iter().map(|s| (&s.id, &s.word, &s.name)))
        .find(|(id, other, _)| *id != own_id && **other == word);
    match taken {
        Some((_, _, name)) => Err(DomainError::InvalidInput(format!(
            "\"{word}\" is already the word for {name}."
        ))),
        None => Ok(word),
    }
}

/// The next free ID, such as "text_3".
fn next_id<'a>(prefix: &str, ids: impl Iterator<Item = &'a String>) -> String {
    let highest = ids.filter_map(|id| number_of(prefix, id)).max();
    format!("{prefix}{}", highest.map_or(1, |n| n + 1))
}

fn number_of(prefix: &str, id: &str) -> Option<u32> {
    let number = id.strip_prefix(prefix)?.parse::<u32>().ok()?;
    (number < u32::MAX && format!("{prefix}{number}") == id).then_some(number)
}

/// Drops entries that this version would not have written itself.
fn sanitize(raw: LauncherItems) -> LauncherItems {
    let mut out = LauncherItems::default();
    for s in raw.snippets {
        let known = out.snippets.iter().any(|o| o.id == s.id);
        if known || number_of("text_", &s.id).is_none() || out.snippets.len() >= MAX_SNIPPETS {
            continue;
        }
        if let (Ok(word), Ok(name), Ok(text)) = (
            clean_word(&out, &s.id, &s.word),
            clean_name(&s.name),
            clean_text(&s.text, MAX_SNIPPET_CHARS),
        ) {
            out.snippets.push(Snippet {
                id: s.id,
                word,
                name,
                text,
            });
        }
    }
    for w in raw.workspaces {
        let known = out.workspaces.iter().any(|o| o.id == w.id);
        if known || number_of("work_", &w.id).is_none() || out.workspaces.len() >= MAX_WORKSPACES {
            continue;
        }
        let items: Vec<WorkspaceItem> = w
            .items
            .into_iter()
            .filter_map(sanitize_item)
            .take(MAX_WORKSPACE_ITEMS)
            .collect();
        if let (Ok(word), Ok(name), false) = (
            clean_word(&out, &w.id, &w.word),
            clean_name(&w.name),
            items.is_empty(),
        ) {
            out.workspaces.push(Workspace {
                id: w.id,
                word,
                name,
                items,
            });
        }
    }
    for n in raw.notes.into_iter().take(MAX_NOTES) {
        let known = out.notes.iter().any(|o| o.id == n.id);
        if known || number_of("note_", &n.id).is_none() {
            continue;
        }
        if let Ok(text) = clean_text(&n.text, MAX_NOTE_CHARS) {
            out.notes.push(Note { text, ..n });
        }
    }
    for s in raw.sites {
        let known = out.sites.iter().any(|o| o.id == s.id);
        if known || number_of("site_", &s.id).is_none() || out.sites.len() >= MAX_SITES {
            continue;
        }
        if let (Ok(word), Ok(name), Ok(url)) = (
            clean_word(&out, &s.id, &s.word),
            clean_name(&s.name),
            clean_site_url(&s.url),
        ) {
            out.sites.push(Site {
                id: s.id,
                word,
                name,
                url,
            });
        }
    }
    for r in raw.reminders.into_iter().take(MAX_REMINDERS) {
        let known = out.reminders.iter().any(|o| o.id == r.id);
        if known || number_of("remind_", &r.id).is_none() {
            continue;
        }
        if let Ok(text) = clean_text(&r.text, MAX_NOTE_CHARS) {
            out.reminders.push(Reminder { text, ..r });
        }
    }
    out.reminders.sort_by_key(|r| r.due_at_ms);
    out
}

fn sanitize_item(item: WorkspaceItem) -> Option<WorkspaceItem> {
    match item {
        WorkspaceItem::App { id, name } => {
            InputGuard::validate_application_id(&id).ok()?;
            let name = sanitize_display_name(&name)?;
            Some(WorkspaceItem::App { id, name })
        }
        // The ID and name always follow from the path.
        WorkspaceItem::Folder { path, .. } => {
            path.is_absolute().then(|| WorkspaceItem::folder(path))
        }
    }
}

#[derive(Default)]
struct State {
    items: LauncherItems,
    /// Folders picked in the dialog that a workspace being edited may use.
    picked: Vec<WorkspaceItem>,
}

/// Thread-safe store. Registered in memory when the app is built, then attached to its file.
#[derive(Default)]
pub struct LauncherItemsStore {
    path: OnceLock<PathBuf>,
    state: Mutex<State>,
}

impl LauncherItemsStore {
    pub fn in_memory() -> Self {
        Self::default()
    }

    /// Loads the file and saves later changes to it. Can only be done once. A file that can't be
    /// read as saved items is set aside instead of being overwritten.
    pub fn attach_file(&self, path: PathBuf) -> Result<(), DomainError> {
        let mut state = self.lock()?;
        let loaded = match std::fs::read_to_string(&path) {
            Ok(json) => {
                let read = parse(&json);
                if read.is_none() {
                    let _ = std::fs::rename(&path, path.with_extension("json.unreadable"));
                }
                read.unwrap_or_default()
            }
            Err(_) => LauncherItems::default(),
        };
        self.path
            .set(path)
            .map_err(|_| invalid("Saved items are already attached to a file."))?;
        state.items = loaded;
        Ok(())
    }

    pub fn list(&self) -> Result<LauncherItems, DomainError> {
        Ok(self.lock()?.items.clone())
    }

    /// Adds a text, or changes the one with `id`.
    pub fn save_snippet(
        &self,
        id: Option<&str>,
        word: &str,
        name: &str,
        text: &str,
    ) -> Result<LauncherItems, DomainError> {
        self.change(|items, _| {
            let snippet = Snippet {
                id: match id {
                    Some(id) => id.to_string(),
                    None => next_id("text_", items.snippets.iter().map(|s| &s.id)),
                },
                word: clean_word(items, id.unwrap_or_default(), word)?,
                name: clean_name(name)?,
                text: clean_text(text, MAX_SNIPPET_CHARS)?,
            };
            place(&mut items.snippets, id, snippet, |s| &s.id, MAX_SNIPPETS)
        })
    }

    /// Adds a workspace, or changes the one with `id`. `app_name` gives the name of an app in the
    /// catalog. Folders must have been picked, or already be part of a workspace.
    pub fn save_workspace(
        &self,
        id: Option<&str>,
        word: &str,
        name: &str,
        item_ids: &[String],
        app_name: impl Fn(&str) -> Option<String>,
    ) -> Result<LauncherItems, DomainError> {
        self.change(|items, picked| {
            if item_ids.is_empty() {
                return Err(invalid("Add at least one app or folder."));
            }
            if item_ids.len() > MAX_WORKSPACE_ITEMS {
                return Err(DomainError::InvalidInput(format!(
                    "A workspace can open up to {MAX_WORKSPACE_ITEMS} things."
                )));
            }
            let saved = items.workspaces.iter().flat_map(|w| &w.items);
            let known: Vec<&WorkspaceItem> = picked.iter().chain(saved).collect();
            let mut chosen: Vec<WorkspaceItem> = Vec::new();
            for wanted in item_ids {
                if chosen.iter().any(|c| c.id() == wanted) {
                    continue;
                }
                let app = InputGuard::validate_application_id(wanted)
                    .ok()
                    .and_then(|()| app_name(wanted))
                    .and_then(|name| sanitize_display_name(&name))
                    .map(|name| WorkspaceItem::App {
                        id: wanted.clone(),
                        name,
                    });
                // An app that was uninstalled can stay in a workspace that has it.
                let item = app
                    .or_else(|| {
                        known
                            .iter()
                            .find(|k| k.id() == wanted)
                            .map(|k| (*k).clone())
                    })
                    .ok_or_else(|| {
                        DomainError::NotFound("This app is no longer in the list.".to_string())
                    })?;
                chosen.push(item);
            }
            let workspace = Workspace {
                id: match id {
                    Some(id) => id.to_string(),
                    None => next_id("work_", items.workspaces.iter().map(|w| &w.id)),
                },
                word: clean_word(items, id.unwrap_or_default(), word)?,
                name: clean_name(name)?,
                items: chosen,
            };
            place(
                &mut items.workspaces,
                id,
                workspace,
                |w| &w.id,
                MAX_WORKSPACES,
            )
        })
    }

    /// Newest first.
    pub fn add_note(&self, text: &str, now_ms: u64) -> Result<LauncherItems, DomainError> {
        self.change(|items, _| {
            if items.notes.len() >= MAX_NOTES {
                return Err(DomainError::InvalidInput(format!(
                    "You can save up to {MAX_NOTES} notes. Remove one first."
                )));
            }
            let note = Note {
                id: next_id("note_", items.notes.iter().map(|n| &n.id)),
                text: clean_text(text, MAX_NOTE_CHARS)?.trim().to_string(),
                created_at_ms: now_ms,
            };
            items.notes.insert(0, note);
            Ok(())
        })
    }

    /// Adds a website, or changes the one with `id`.
    pub fn save_site(
        &self,
        id: Option<&str>,
        word: &str,
        name: &str,
        url: &str,
    ) -> Result<LauncherItems, DomainError> {
        self.change(|items, _| {
            let site = Site {
                id: match id {
                    Some(id) => id.to_string(),
                    None => next_id("site_", items.sites.iter().map(|s| &s.id)),
                },
                word: clean_word(items, id.unwrap_or_default(), word)?,
                name: clean_name(name)?,
                url: clean_site_url(url)?,
            };
            place(&mut items.sites, id, site, |s| &s.id, MAX_SITES)
        })
    }

    /// The address to open for a saved website and the words typed after its word.
    pub fn site_address(&self, id: &str, words: &str) -> Result<String, DomainError> {
        let state = self.lock()?;
        let site = state.items.sites.iter().find(|s| s.id == id);
        site_url(&site.ok_or_else(gone)?.url, words)
    }

    pub fn add_reminder(
        &self,
        text: &str,
        due_at_ms: u64,
        repeat: Repeat,
        now_ms: u64,
    ) -> Result<LauncherItems, DomainError> {
        if due_at_ms <= now_ms || due_at_ms - now_ms > MAX_AHEAD_MS {
            return Err(invalid("Choose a time that is still to come."));
        }
        self.change(|items, _| {
            if items.reminders.len() >= MAX_REMINDERS {
                return Err(DomainError::InvalidInput(format!(
                    "You can save up to {MAX_REMINDERS} reminders. Remove one first."
                )));
            }
            items.reminders.push(Reminder {
                id: next_id("remind_", items.reminders.iter().map(|r| &r.id)),
                text: clean_text(text, MAX_NOTE_CHARS)?.trim().to_string(),
                due_at_ms,
                repeat,
            });
            items.reminders.sort_by_key(|r| r.due_at_ms);
            Ok(())
        })
    }

    /// Takes the reminders whose time has come. Those that repeat move to their next time, which
    /// `later` works out from a time and a number of days. A time missed while DeskPilot was
    /// closed counts once.
    pub fn take_due(
        &self,
        now_ms: u64,
        later: impl Fn(u64, u16) -> u64,
    ) -> Result<Vec<Reminder>, DomainError> {
        let is_due = |r: &Reminder| r.due_at_ms <= now_ms;
        if !self.lock()?.items.reminders.iter().any(is_due) {
            return Ok(Vec::new());
        }
        let mut due = Vec::new();
        self.change(|items, _| {
            due = items
                .reminders
                .iter()
                .filter(|r| is_due(r))
                .cloned()
                .collect();
            items.reminders.retain_mut(|r| {
                let Some(days) = r.repeat.days().filter(|_| is_due(r)) else {
                    return !is_due(r);
                };
                while r.due_at_ms <= now_ms {
                    // Always moves forward, whatever `later` answers.
                    r.due_at_ms = later(r.due_at_ms, days).max(r.due_at_ms + 60 * 60 * 1000);
                }
                true
            });
            items.reminders.sort_by_key(|r| r.due_at_ms);
            Ok(())
        })?;
        Ok(due)
    }

    /// Removes a text, workspace, website, note or reminder.
    pub fn remove(&self, id: &str) -> Result<LauncherItems, DomainError> {
        self.change(|items, _| {
            let count = |i: &LauncherItems| {
                i.snippets.len()
                    + i.workspaces.len()
                    + i.notes.len()
                    + i.sites.len()
                    + i.reminders.len()
            };
            let before = count(items);
            items.snippets.retain(|s| s.id != id);
            items.workspaces.retain(|w| w.id != id);
            items.notes.retain(|n| n.id != id);
            items.sites.retain(|s| s.id != id);
            items.reminders.retain(|r| r.id != id);
            if count(items) == before {
                return Err(gone());
            }
            Ok(())
        })
    }

    /// Remembers a folder from the dialog until it is saved in a workspace.
    pub fn add_picked_folder(&self, path: PathBuf) -> Result<WorkspaceItem, DomainError> {
        let item = WorkspaceItem::folder(path);
        let mut state = self.lock()?;
        state.picked.retain(|p| p.id() != item.id());
        if state.picked.len() >= MAX_PICKED_FOLDERS {
            state.picked.remove(0);
        }
        state.picked.push(item.clone());
        Ok(item)
    }

    pub fn snippet(&self, id: &str) -> Result<Snippet, DomainError> {
        let state = self.lock()?;
        let found = state.items.snippets.iter().find(|s| s.id == id);
        found.cloned().ok_or_else(gone)
    }

    pub fn workspace_item(&self, id: &str, index: usize) -> Result<WorkspaceItem, DomainError> {
        let state = self.lock()?;
        let workspace = state.items.workspaces.iter().find(|w| w.id == id);
        workspace
            .and_then(|w| w.items.get(index))
            .cloned()
            .ok_or_else(gone)
    }

    /// Applies one change and saves it. Nothing changes when it is refused or can't be saved.
    fn change(
        &self,
        change: impl FnOnce(&mut LauncherItems, &[WorkspaceItem]) -> Result<(), DomainError>,
    ) -> Result<LauncherItems, DomainError> {
        let mut state = self.lock()?;
        let mut updated = state.items.clone();
        change(&mut updated, &state.picked)?;
        if let Some(path) = self.path.get() {
            let file = ItemsFile {
                version: FORMAT_VERSION,
                items: &updated,
            };
            serde_json::to_string_pretty(&file)
                .ok()
                .and_then(|json| write_atomic(path, &json).ok())
                .ok_or_else(|| {
                    DomainError::OperationFailed("This could not be saved on this PC.".to_string())
                })?;
        }
        state.items = updated.clone();
        Ok(updated)
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>, DomainError> {
        self.state
            .lock()
            .map_err(|_| DomainError::InternalError("Saved items lock poisoned".to_string()))
    }
}

/// Replaces the entry with `id`, or adds a new one at the end.
fn place<T>(
    list: &mut Vec<T>,
    id: Option<&str>,
    entry: T,
    id_of: impl Fn(&T) -> &String,
    max: usize,
) -> Result<(), DomainError> {
    match id {
        Some(id) => {
            let old = list.iter_mut().find(|e| id_of(e) == id).ok_or_else(gone)?;
            *old = entry;
        }
        None if list.len() >= max => {
            return Err(DomainError::InvalidInput(format!(
                "You can save up to {max} of these. Remove one first."
            )));
        }
        None => list.push(entry),
    }
    Ok(())
}

/// Entries are read one by one, so a damaged one never loses the others.
fn parse(json: &str) -> Option<LauncherItems> {
    fn list<T: serde::de::DeserializeOwned>(items: &serde_json::Value, key: &str) -> Vec<T> {
        let entries = items.get(key).and_then(|v| v.as_array());
        entries
            .into_iter()
            .flatten()
            .filter_map(|v| serde_json::from_value(v.clone()).ok())
            .collect()
    }
    let file: serde_json::Value = serde_json::from_str(json).ok()?;
    if file.get("version")?.as_u64()? != u64::from(FORMAT_VERSION) {
        return None;
    }
    let items = file.get("items")?;
    Some(sanitize(LauncherItems {
        snippets: list(items, "snippets"),
        workspaces: list(items, "workspaces"),
        notes: list(items, "notes"),
        sites: list(items, "sites"),
        reminders: list(items, "reminders"),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "app_0123456789abcdef0123456789abcdef";

    fn folder_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(name)
    }

    fn names(id: &str) -> Option<String> {
        (id == APP).then(|| "Slack".to_string())
    }

    fn message(result: Result<LauncherItems, DomainError>) -> String {
        match result {
            Err(DomainError::InvalidInput(m) | DomainError::NotFound(m)) => m,
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    #[test]
    fn texts_are_added_changed_and_removed() {
        let store = LauncherItemsStore::in_memory();
        let items = store
            .save_snippet(None, " Mail ", "My address", "hello@example.com")
            .unwrap();
        assert_eq!(items.snippets[0].word, "mail");
        let id = items.snippets[0].id.clone();
        let text = "Hi,\r\n\tthank you\u{7}";
        store
            .save_snippet(Some(&id), "mail", "Reply", text)
            .unwrap();
        assert_eq!(store.snippet(&id).unwrap().text, "Hi,\r\n\tthank you");
        assert!(store.remove(&id).unwrap().snippets.is_empty());
        assert!(store.snippet(&id).is_err());
        assert!(store.remove(&id).is_err());
        assert!(store.save_snippet(Some(&id), "mail", "Reply", "x").is_err());
    }

    #[test]
    fn a_word_leads_to_one_thing_only() {
        let store = LauncherItemsStore::in_memory();
        store
            .save_snippet(None, "work", "Work address", "1 Main Street")
            .unwrap();
        let ids = [APP.to_string()];
        assert_eq!(
            message(store.save_workspace(None, "WORK", "Work", &ids, names)),
            "\"work\" is already the word for Work address."
        );
        for word in ["", "two words", "a/b"] {
            assert!(store.save_snippet(None, word, "Name", "text").is_err());
        }
        assert_eq!(
            message(store.save_snippet(None, "x", " ", "t")),
            "Add a name."
        );
        assert_eq!(
            message(store.save_snippet(None, "x", "N", " \n")),
            "Add some text."
        );
    }

    #[test]
    fn a_workspace_takes_known_apps_and_picked_folders_only() {
        let store = LauncherItemsStore::in_memory();
        let folder = store.add_picked_folder(folder_path("Projects")).unwrap();
        let ids = [
            APP.to_string(),
            folder.id().to_string(),
            // Named twice, opened once.
            APP.to_string(),
        ];
        let items = store
            .save_workspace(None, "work", "Work", &ids, names)
            .unwrap();
        assert_eq!(items.workspaces[0].items.len(), 2);
        let id = &items.workspaces[0].id;
        assert_eq!(store.workspace_item(id, 1).unwrap(), folder);
        assert!(store.workspace_item(id, 2).is_err());

        let other_folder = folder_id(&folder_path("Secret"));
        for bad in [
            other_folder.as_str(),
            "C:\\Windows",
            "app_ffffffffffffffffffffffffffffffff",
        ] {
            let ids = [bad.to_string()];
            let saved = store.save_workspace(None, "bad", "Bad", &ids, names);
            assert!(saved.is_err(), "{bad}");
        }
        assert!(store.save_workspace(None, "no", "No", &[], names).is_err());
        // An app that is gone from the catalog can stay when the workspace is edited.
        let edited = store.save_workspace(Some(id), "work", "Work 2", &ids, |_| None);
        assert_eq!(edited.unwrap().workspaces[0].items.len(), 2);
    }

    #[test]
    fn notes_are_newest_first() {
        let store = LauncherItemsStore::in_memory();
        store.add_note(" one ", 1).unwrap();
        let items = store.add_note("two", 2).unwrap();
        let texts: Vec<_> = items.notes.iter().map(|n| n.text.as_str()).collect();
        assert_eq!(texts, ["two", "one"]);
        assert_ne!(items.notes[0].id, items.notes[1].id);
        assert!(store.add_note(&"x".repeat(MAX_NOTE_CHARS + 1), 3).is_err());
    }

    #[test]
    fn everything_is_there_after_a_restart_and_bad_entries_are_dropped() {
        let path = folder_path(&format!("deskpilot-items-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let store = LauncherItemsStore::in_memory();
        store.attach_file(path.clone()).unwrap();
        let folder = store.add_picked_folder(folder_path("Projects")).unwrap();
        store
            .save_snippet(None, "mail", "Address", "a@example.com")
            .unwrap();
        store
            .save_workspace(
                None,
                "work",
                "Work",
                &[APP.into(), folder.id().into()],
                names,
            )
            .unwrap();
        let saved = store.add_note("buy milk", 7).unwrap();

        let again = LauncherItemsStore::in_memory();
        again.attach_file(path.clone()).unwrap();
        assert_eq!(again.list().unwrap(), saved);

        let mut file: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let bad = serde_json::json!([
            { "id": "text_1", "word": "mail", "name": "Address", "text": "a@example.com" },
            { "id": "text_1", "word": "other", "name": "Same ID", "text": "x" },
            { "id": "text_2", "word": "mail", "name": "Same word", "text": "x" },
            { "id": "../text", "word": "bad", "name": "Bad ID", "text": "x" },
            { "id": 5 }
        ]);
        file["items"]["snippets"] = bad;
        std::fs::write(&path, file.to_string()).unwrap();
        let damaged = LauncherItemsStore::in_memory();
        damaged.attach_file(path.clone()).unwrap();
        assert_eq!(damaged.list().unwrap(), saved);

        // A file that is not ours to understand is kept aside.
        std::fs::write(&path, "{ not json").unwrap();
        let empty = LauncherItemsStore::in_memory();
        empty.attach_file(path.clone()).unwrap();
        assert_eq!(empty.list().unwrap(), LauncherItems::default());
        let aside = path.with_extension("json.unreadable");
        assert_eq!(std::fs::read_to_string(&aside).unwrap(), "{ not json");
        let _ = std::fs::remove_file(aside);
    }

    #[test]
    fn a_website_takes_words_and_shares_words_with_the_other_items() {
        let store = LauncherItemsStore::in_memory();
        store.save_snippet(None, "mail", "Mail", "a@b.c").unwrap();
        assert!(
            store
                .save_site(None, "mail", "Mail", "example.com")
                .is_err()
        );
        let items = store
            .save_site(None, "shop", "Shop", "shop.example/s?k={words}")
            .unwrap();
        assert_eq!(items.sites[0].url, "https://shop.example/s?k={words}");
        assert_eq!(
            store.site_address("site_1", "red shoes & socks").unwrap(),
            "https://shop.example/s?k=red%20shoes%20%26%20socks"
        );
        assert!(store.site_address("site_2", "x").is_err());
        assert!(store.remove("site_1").unwrap().sites.is_empty());
    }

    #[test]
    fn reminders_ring_once_or_move_to_their_next_time() {
        const DAY: u64 = 24 * 60 * 60 * 1000;
        let later = |ms: u64, days: u16| ms + u64::from(days) * DAY;
        let store = LauncherItemsStore::in_memory();
        let now = 10 * DAY;
        assert!(store.add_reminder("late", now, Repeat::Never, now).is_err());
        store
            .add_reminder("bins", now + 2000, Repeat::Weekly, now)
            .unwrap();
        let items = store
            .add_reminder("call mum", now + 1000, Repeat::Never, now)
            .unwrap();
        assert_eq!(items.reminders[0].text, "call mum");

        assert!(store.take_due(now, later).unwrap().is_empty());
        // DeskPilot was closed for ten days: each rings once.
        let due = store.take_due(now + 10 * DAY, later).unwrap();
        assert_eq!(due.len(), 2);
        let left = store.list().unwrap().reminders;
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].due_at_ms, now + 2000 + 14 * DAY);
        // A clock that does not move forward can't hang DeskPilot.
        store.take_due(now + 30 * DAY, |ms, _| ms).unwrap();
    }

    #[test]
    fn websites_and_reminders_are_read_back_and_bad_ones_dropped() {
        let json = r#"{"version":1,"items":{
            "sites":[{"id":"site_1","word":"news","name":"News","url":"https://news.example/"},
                     {"id":"site_2","word":"bad","name":"Bad","url":"file:///c:/x"}],
            "reminders":[{"id":"remind_1","text":"b","dueAtMs":20,"repeat":"daily"},
                         {"id":"remind_2","text":"a","dueAtMs":10},
                         {"id":"other","text":"c","dueAtMs":5}]}}"#;
        let items = parse(json).unwrap();
        assert_eq!(items.sites.len(), 1);
        let texts: Vec<_> = items.reminders.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["a", "b"]);
        assert_eq!(items.reminders[1].repeat, Repeat::Daily);
    }
}
