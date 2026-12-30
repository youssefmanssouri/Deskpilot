//! File and folder search for the quick launcher.
//!
//! - Only the user's own Desktop, Documents, Downloads, Pictures, Music and Videos folders are
//!   read, and only when they are on a local drive.
//! - Only names, folders and modification times are read, never file contents. The index lives in
//!   memory and is never written to disk.
//! - The UI sends a query and receives opaque IDs, names and a folder label such as
//!   "Documents › Work". Full paths stay here, and only an item that was returned by a search
//!   can be opened, after it has been checked again.
//! - Programs, scripts and shortcuts are found but never opened: they can only be shown in
//!   their folder. Starting programs stays the job of `ApplicationLauncherService`.

use crate::core::ApplicationLauncherService;
use crate::error::DomainError;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::cmp::Reverse;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant, SystemTime};

/// Upper bounds that keep a huge folder tree from using unbounded time or memory.
const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 8;
/// How long an index is reused before the next launcher opening rebuilds it.
const MAX_INDEX_AGE: Duration = Duration::from_secs(120);
/// Smaller files are not worth cleaning up.
const MIN_BIG_FILE: u64 = 50 * 1024 * 1024;
const MIN_QUERY_CHARS: usize = 2;
const MAX_QUERY_CHARS: usize = 100;
/// How many returned results stay openable. Far more than one launcher session shows.
const MAX_REMEMBERED_RESULTS: usize = 500;

/// Folders that hold thousands of generated files nobody searches for by name.
const SKIPPED_FOLDERS: [&str; 3] = ["node_modules", "$recycle.bin", "__pycache__"];

/// Extensions that run code or redirect elsewhere when opened. Windows' own list
/// (`AssocIsDangerous`) is applied on top of this one.
const UNSAFE_EXTENSIONS: &[&str] = &[
    "ade",
    "adp",
    "app",
    "appinstaller",
    "application",
    "appref-ms",
    "appx",
    "appxbundle",
    "bat",
    "chm",
    "cmd",
    "com",
    "cpl",
    "diagcab",
    "dll",
    "exe",
    "gadget",
    "hlp",
    "hta",
    "inf",
    "ins",
    "iso",
    "isp",
    "jar",
    "jnlp",
    "js",
    "jse",
    "library-ms",
    "lnk",
    "mde",
    "msc",
    "msh",
    "msh1",
    "msh2",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "ocx",
    "pif",
    "ps1",
    "ps1xml",
    "ps2",
    "psc1",
    "psd1",
    "psm1",
    "py",
    "pyc",
    "pyw",
    "pyz",
    "rdp",
    "reg",
    "scf",
    "scr",
    "sct",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "shb",
    "shs",
    "sys",
    "theme",
    "themepack",
    "url",
    "vb",
    "vbe",
    "vbs",
    "vhd",
    "vhdx",
    "website",
    "ws",
    "wsb",
    "wsc",
    "wsf",
    "wsh",
    "xbap",
    "xll",
];

/// A folder that is searched, with the name shown to the user.
#[derive(Debug, Clone)]
pub struct SearchRoot {
    pub label: String,
    pub path: PathBuf,
}

#[derive(Debug)]
struct Entry {
    path: PathBuf,
    /// Name in lower case without accents.
    folded: String,
    root: usize,
    is_folder: bool,
    modified: Option<SystemTime>,
    /// Bytes on this PC; 0 for folders and files that are only online.
    size: u64,
}

#[derive(Debug)]
struct Index {
    roots: Vec<SearchRoot>,
    entries: Vec<Entry>,
    built_at: Instant,
}

/// One search result as the UI sees it: no full path.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileResultDto {
    pub id: String,
    pub name: String,
    /// Where it is, e.g. "Documents › Work".
    pub folder: String,
    pub is_folder: bool,
    /// False for programs, scripts and shortcuts, which can only be shown in their folder.
    pub can_open: bool,
}

/// A file and the space it takes.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SizedFileDto {
    #[serde(flatten)]
    pub file: FileResultDto,
    pub bytes: u64,
}

/// Thread-safe holder of the in-memory index, managed as Tauri state.
#[derive(Debug, Default)]
pub struct FileSearchStore {
    /// `None` while file search is off.
    index: RwLock<Option<Option<Index>>>,
    /// Held while building, so simultaneous requests build once.
    building: Mutex<()>,
    /// Results the UI has been given: the only items it can open.
    returned: Mutex<HashMap<String, PathBuf>>,
}

impl FileSearchStore {
    /// Starts switched off; `setup` applies the user's setting.
    pub fn new() -> Self {
        Self::default()
    }

    /// Turning the search off forgets the index and every returned result.
    pub fn set_enabled(&self, enabled: bool) {
        let mut index = self.index.write().unwrap_or_else(PoisonError::into_inner);
        if enabled {
            index.get_or_insert(None);
        } else {
            *index = None;
            self.returned
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clear();
        }
    }

    /// Rebuilds the index unless the current one is recent. Does nothing while switched off.
    pub fn refresh(&self, roots: impl FnOnce() -> Vec<SearchRoot>) {
        self.refresh_if_older_than(MAX_INDEX_AGE, roots);
    }

    fn refresh_if_older_than(&self, age: Duration, roots: impl FnOnce() -> Vec<SearchRoot>) {
        let _building = self.building.lock().unwrap_or_else(PoisonError::into_inner);
        match &*self.index.read().unwrap_or_else(PoisonError::into_inner) {
            None => return,
            Some(Some(index)) if index.built_at.elapsed() < age => return,
            Some(_) => {}
        }
        // No index lock is held while folders are read, so searching stays responsive.
        let fresh = build_index(roots());
        let mut index = self.index.write().unwrap_or_else(PoisonError::into_inner);
        // The search may have been switched off in the meantime.
        if let Some(slot) = index.as_mut() {
            *slot = Some(fresh);
        }
    }

    /// Rebuilds the index now, for lists where a file that just changed matters.
    pub fn refresh_now(&self, roots: impl FnOnce() -> Vec<SearchRoot>) {
        self.refresh_if_older_than(Duration::ZERO, roots);
    }

    /// Best matches for `query`. Every word must appear in the name. Names that start with the
    /// query come first, then names with a word that does, then the most recently changed.
    pub fn search(
        &self,
        query: &str,
        limit: usize,
        can_open: impl Fn(&Path) -> bool,
    ) -> Vec<FileResultDto> {
        let query = fold(query.trim());
        let length = query.chars().count();
        if !(MIN_QUERY_CHARS..=MAX_QUERY_CHARS).contains(&length) {
            return Vec::new();
        }
        let words: Vec<&str> = query.split_whitespace().collect();
        let guard = self.index.read().unwrap_or_else(PoisonError::into_inner);
        let Some(Some(index)) = &*guard else {
            return Vec::new();
        };

        let mut matches: Vec<(u8, Reverse<Option<SystemTime>>, &Entry)> = index
            .entries
            .iter()
            .filter(|e| words.iter().all(|w| e.folded.contains(w)))
            .map(|e| (match_rank(&e.folded, &query), Reverse(e.modified), e))
            .collect();
        matches.sort_by(|a, b| {
            (a.0, a.1, &a.2.folded, &a.2.path).cmp(&(b.0, b.1, &b.2.folded, &b.2.path))
        });

        let mut returned = self.returned.lock().unwrap_or_else(PoisonError::into_inner);
        if returned.len() + limit > MAX_REMEMBERED_RESULTS {
            returned.clear();
        }
        matches
            .into_iter()
            .take(limit)
            .map(|(_, _, entry)| remember(&mut returned, index, entry, &can_open))
            .collect()
    }

    /// The biggest files, as the UI may open them.
    pub fn biggest(&self, limit: usize, can_open: impl Fn(&Path) -> bool) -> Vec<SizedFileDto> {
        self.pick(limit, can_open, |_, entry| entry.size >= MIN_BIG_FILE)
    }

    /// Files directly in Downloads that were not changed since `before`, biggest first.
    pub fn old_downloads(
        &self,
        limit: usize,
        before: SystemTime,
        can_open: impl Fn(&Path) -> bool,
    ) -> Vec<SizedFileDto> {
        self.pick(limit, can_open, |root, entry| {
            root.label == "Downloads"
                && entry.path.parent() == Some(&root.path)
                && entry.size > 0
                && entry.modified.is_some_and(|m| m < before)
        })
    }

    fn pick(
        &self,
        limit: usize,
        can_open: impl Fn(&Path) -> bool,
        wanted: impl Fn(&SearchRoot, &Entry) -> bool,
    ) -> Vec<SizedFileDto> {
        let guard = self.index.read().unwrap_or_else(PoisonError::into_inner);
        let Some(Some(index)) = &*guard else {
            return Vec::new();
        };
        let mut found: Vec<&Entry> = index
            .entries
            .iter()
            .filter(|e| !e.is_folder && wanted(&index.roots[e.root], e))
            .collect();
        found.sort_by(|a, b| (Reverse(a.size), &a.path).cmp(&(Reverse(b.size), &b.path)));
        found.truncate(limit);
        let mut returned = self.returned.lock().unwrap_or_else(PoisonError::into_inner);
        if returned.len() + found.len() > MAX_REMEMBERED_RESULTS {
            returned.clear();
        }
        found
            .into_iter()
            .map(|entry| SizedFileDto {
                file: remember(&mut returned, index, entry, &can_open),
                bytes: entry.size,
            })
            .collect()
    }

    /// Leaves out a file that was moved away, until the folders are read again.
    pub fn forget(&self, id: &str) {
        let path = self
            .returned
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        let mut guard = self.index.write().unwrap_or_else(PoisonError::into_inner);
        if let (Some(path), Some(Some(index))) = (path, guard.as_mut()) {
            index.entries.retain(|e| e.path != path);
        }
    }

    /// Returns the path behind a result, checked again: it must still exist and still be inside
    /// one of the searched folders on a local drive.
    pub fn resolve(&self, id: &str) -> Result<PathBuf, DomainError> {
        validate_file_id(id)?;
        let gone =
            || DomainError::NotFound("This item is no longer there. Search again.".to_string());
        let path = self
            .returned
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or_else(gone)?;
        let canonical = std::fs::canonicalize(&path).map_err(|_| gone())?;
        ApplicationLauncherService::validate_canonical_prefix(&canonical)?;
        let clean = ApplicationLauncherService::normalize_verbatim_path(canonical);

        let guard = self.index.read().unwrap_or_else(PoisonError::into_inner);
        let inside = matches!(&*guard, Some(Some(index))
            if index.roots.iter().any(|r| clean.starts_with(&r.path)));
        if inside {
            Ok(clean)
        } else {
            Err(DomainError::PermissionDenied(
                "This item is outside the folders DeskPilot searches.".to_string(),
            ))
        }
    }
}

/// Describes an entry for the UI, which may then open it.
fn remember(
    returned: &mut HashMap<String, PathBuf>,
    index: &Index,
    entry: &Entry,
    can_open: impl Fn(&Path) -> bool,
) -> FileResultDto {
    let id = file_id(&entry.path);
    returned.insert(id.clone(), entry.path.clone());
    FileResultDto {
        id,
        name: file_name(&entry.path),
        folder: folder_label(&index.roots[entry.root], &entry.path),
        is_folder: entry.is_folder,
        can_open: entry.is_folder || can_open(&entry.path),
    }
}

/// True unless opening the file could run code. Files with an empty extension ("a.exe.") are
/// refused because Windows ignores the trailing dot.
pub fn has_safe_extension(path: &Path) -> bool {
    match path.extension() {
        None => true,
        Some(ext) => ext.to_str().is_some_and(|ext| {
            let ext = ext.trim().to_ascii_lowercase();
            !ext.is_empty() && !UNSAFE_EXTENSIONS.contains(&ext.as_str())
        }),
    }
}

/// Keeps usable roots only: existing local folders, none of them inside another.
fn usable_roots(roots: Vec<SearchRoot>) -> Vec<SearchRoot> {
    let resolved: Vec<SearchRoot> = roots
        .into_iter()
        .filter_map(|root| {
            // A redirected folder on a network share resolves to a UNC path and is left out.
            let canonical = std::fs::canonicalize(&root.path).ok()?;
            ApplicationLauncherService::validate_canonical_prefix(&canonical).ok()?;
            let path = ApplicationLauncherService::normalize_verbatim_path(canonical);
            path.is_dir().then_some(SearchRoot { path, ..root })
        })
        .collect();
    let mut kept: Vec<SearchRoot> = Vec::new();
    for (i, root) in resolved.iter().enumerate() {
        let nested = resolved
            .iter()
            .any(|o| o.path != root.path && root.path.starts_with(&o.path));
        let repeated = resolved[..i].iter().any(|o| o.path == root.path);
        if !nested && !repeated {
            kept.push(root.clone());
        }
    }
    kept
}

/// Reads the folders level by level, so the limit cuts off the deepest items first.
fn build_index(roots: Vec<SearchRoot>) -> Index {
    let roots = usable_roots(roots);
    let mut entries = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize, usize)> = roots
        .iter()
        .enumerate()
        .map(|(i, r)| (r.path.clone(), i, 1))
        .collect();
    'folders: while let Some((folder, root, depth)) = queue.pop_front() {
        // Folders that cannot be read are skipped.
        let Ok(items) = std::fs::read_dir(&folder) else {
            continue;
        };
        for item in items.flatten() {
            // Does not follow links, so a link can never lead outside the searched folders.
            let Ok(metadata) = item.metadata() else {
                continue;
            };
            let name = item.file_name().to_string_lossy().into_owned();
            let folded = fold(&name);
            if metadata.is_symlink()
                || is_hidden(&name, &metadata)
                || SKIPPED_FOLDERS.contains(&folded.as_str())
            {
                continue;
            }
            if entries.len() == MAX_ENTRIES {
                break 'folders;
            }
            let path = item.path();
            if metadata.is_dir() && depth < MAX_DEPTH {
                queue.push_back((path.clone(), root, depth + 1));
            }
            entries.push(Entry {
                path,
                folded,
                root,
                is_folder: metadata.is_dir(),
                modified: metadata.modified().ok(),
                size: size_on_pc(&metadata),
            });
        }
    }
    Index {
        roots,
        entries,
        built_at: Instant::now(),
    }
}

/// Files that OneDrive keeps online take no space here.
fn size_on_pc(metadata: &std::fs::Metadata) -> u64 {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
        const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        let online = FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
        if metadata.file_attributes() & online != 0 {
            return 0;
        }
    }
    if metadata.is_file() {
        metadata.len()
    } else {
        0
    }
}

fn is_hidden(name: &str, metadata: &std::fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
        if metadata.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0 {
            return true;
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = metadata;
    // "~$" marks the lock files Office leaves next to an open document.
    name.starts_with('.') || name.starts_with("~$")
}

/// 0: starts with the query. 1: a later word does. 2: contains it, or only its words.
pub(crate) fn match_rank(folded: &str, query: &str) -> u8 {
    if folded.starts_with(query) {
        return 0;
    }
    let word_start = folded.match_indices(query).any(|(at, _)| {
        folded[..at]
            .chars()
            .next_back()
            .is_some_and(|c| !c.is_alphanumeric())
    });
    if word_start { 1 } else { 2 }
}

/// Lower case without the accents used in French, Spanish, German and similar languages.
pub(crate) fn fold(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            other => other,
        })
        // Combining accents, as macOS writes them in file names.
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect()
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn folder_label(root: &SearchRoot, path: &Path) -> String {
    let inner = path
        .parent()
        .and_then(|p| p.strip_prefix(&root.path).ok())
        .map(|p| {
            p.iter()
                .map(|part| part.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    std::iter::once(root.label.clone())
        .chain(inner)
        .collect::<Vec<_>>()
        .join(" › ")
}

fn file_id(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let hex: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    format!("file_{hex}")
}

fn validate_file_id(id: &str) -> Result<(), DomainError> {
    let valid = id.strip_prefix("file_").is_some_and(|hex| {
        hex.len() == 32
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    });
    if valid {
        Ok(())
    } else {
        Err(DomainError::InvalidInput(
            "Invalid file identifier.".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A folder under the system temp folder that is removed afterwards.
    struct TestFolder(PathBuf);

    impl TestFolder {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "deskpilot-file-search-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn file(&self, relative: &str) -> PathBuf {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"x").unwrap();
            path
        }

        fn root(&self, label: &str, relative: &str) -> SearchRoot {
            SearchRoot {
                label: label.to_string(),
                path: self.0.join(relative),
            }
        }
    }

    impl Drop for TestFolder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn store_with(roots: Vec<SearchRoot>) -> FileSearchStore {
        let store = FileSearchStore::new();
        store.set_enabled(true);
        store.refresh(|| roots);
        store
    }

    fn names(store: &FileSearchStore, query: &str) -> Vec<String> {
        store
            .search(query, 10, has_safe_extension)
            .into_iter()
            .map(|r| r.name)
            .collect()
    }

    #[test]
    fn finds_files_and_folders_and_never_returns_paths() {
        let t = TestFolder::new();
        t.file("docs/Work/Budget 2026.xlsx");
        let store = store_with(vec![t.root("Documents", "docs")]);

        let results = store.search("budget", 10, has_safe_extension);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "Budget 2026.xlsx");
        assert_eq!(results[0].folder, "Documents › Work");
        assert!(results[0].can_open && !results[0].is_folder);
        let json = serde_json::to_string(&results).unwrap();
        assert!(!json.contains("deskpilot-file-search"));

        let folders = store.search("work", 10, has_safe_extension);
        assert!(folders[0].is_folder && folders[0].can_open);
        assert_eq!(folders[0].folder, "Documents");
    }

    #[test]
    fn ranks_prefix_then_word_then_other_matches_and_needs_every_word() {
        let t = TestFolder::new();
        t.file("d/unreported.txt");
        t.file("d/my report.txt");
        t.file("d/report.txt");
        let store = store_with(vec![t.root("D", "d")]);
        assert_eq!(
            names(&store, "report"),
            ["report.txt", "my report.txt", "unreported.txt"]
        );
        assert_eq!(names(&store, "report my"), ["my report.txt"]);
        assert!(names(&store, "r").is_empty(), "one letter is too short");
        assert!(names(&store, &"r".repeat(101)).is_empty());
    }

    #[test]
    fn ignores_case_and_accents() {
        let t = TestFolder::new();
        t.file("d/Résumé.pdf");
        t.file("d/E\u{301}te\u{301}.txt");
        let store = store_with(vec![t.root("D", "d")]);
        assert_eq!(names(&store, "RESUME"), ["Résumé.pdf"]);
        assert_eq!(names(&store, "résumé"), ["Résumé.pdf"]);
        assert_eq!(names(&store, "été").len(), 1);
    }

    #[test]
    fn skips_hidden_and_generated_items() {
        let t = TestFolder::new();
        t.file("d/.secret/note.txt");
        t.file("d/~$note.docx");
        t.file("d/node_modules/note.js");
        t.file("d/note.txt");
        let store = store_with(vec![t.root("D", "d")]);
        assert_eq!(names(&store, "note"), ["note.txt"]);
    }

    #[test]
    fn does_not_list_nested_or_repeated_roots_twice() {
        let t = TestFolder::new();
        t.file("d/inner/plan.txt");
        let store = store_with(vec![
            t.root("Inner", "d/inner"),
            t.root("D", "d"),
            t.root("Again", "d"),
            t.root("Missing", "nope"),
        ]);
        let results = store.search("plan", 10, has_safe_extension);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].folder, "D › inner");
    }

    #[test]
    fn programs_scripts_and_shortcuts_are_found_but_not_openable() {
        for name in [
            "a.exe", "a.EXE", "a.bat", "a.ps1", "a.lnk", "a.url", "a.js", "a.msi", "a.exe.",
            "a.exe ",
        ] {
            assert!(!has_safe_extension(Path::new(name)), "{name}");
        }
        for name in ["a.pdf", "a.docx", "a.txt", "README", "a.exe.txt"] {
            assert!(has_safe_extension(Path::new(name)), "{name}");
        }
        let t = TestFolder::new();
        t.file("d/setup.exe");
        let store = store_with(vec![t.root("D", "d")]);
        let results = store.search("setup", 10, has_safe_extension);
        assert!(!results[0].can_open);
    }

    #[test]
    fn resolves_only_returned_items_that_still_exist() {
        let t = TestFolder::new();
        let path = t.file("d/plan.txt");
        let store = store_with(vec![t.root("D", "d")]);
        let id = file_id(&fs::canonicalize(&path).unwrap());
        assert!(matches!(store.resolve(&id), Err(DomainError::NotFound(_))));

        let id = store.search("plan", 10, has_safe_extension)[0].id.clone();
        assert_eq!(store.resolve(&id).unwrap().file_name(), path.file_name());
        for bad in [
            "",
            "file_",
            "file_xyz",
            r"C:\Windows\notepad.exe",
            "file_../../x",
        ] {
            assert!(matches!(
                store.resolve(bad),
                Err(DomainError::InvalidInput(_))
            ));
        }

        fs::remove_file(&path).unwrap();
        assert!(matches!(store.resolve(&id), Err(DomainError::NotFound(_))));
    }

    #[test]
    fn switching_off_forgets_everything_and_prevents_indexing() {
        let t = TestFolder::new();
        t.file("d/plan.txt");
        let store = store_with(vec![t.root("D", "d")]);
        let id = store.search("plan", 10, has_safe_extension)[0].id.clone();
        store.set_enabled(false);
        assert!(names(&store, "plan").is_empty());
        assert!(store.resolve(&id).is_err());
        store.refresh(|| panic!("folders must not be looked up while the search is off"));
        assert!(names(&store, "plan").is_empty());
    }

    #[test]
    fn a_recent_index_is_reused_and_an_old_one_rebuilt() {
        let t = TestFolder::new();
        t.file("d/plan.txt");
        let store = store_with(vec![t.root("D", "d")]);
        t.file("d/plan b.txt");
        store.refresh(|| panic!("a recent index must be reused"));
        assert_eq!(names(&store, "plan").len(), 1);
        store.refresh_if_older_than(Duration::ZERO, || vec![t.root("D", "d")]);
        assert_eq!(names(&store, "plan").len(), 2);
    }
}
