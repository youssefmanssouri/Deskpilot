//! What Windows lists under "Installed apps": how big an app is, and how it is removed.
//!
//! DeskPilot never removes an app itself. It starts the uninstaller that the app registered, or
//! opens the Windows page for it. No Windows dependencies here, so the rules can be tested.

use crate::core::ApplicationIdentity;
use crate::models::{DiscoveredApplication, DiscoverySource};
use std::path::{Component, Path, PathBuf};

/// One entry of the Uninstall registry keys.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledEntry {
    pub key_name: String,
    pub source: DiscoverySource,
    pub display_name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub install_location: Option<String>,
    pub size_bytes: Option<u64>,
    /// With environment variables already filled in.
    pub uninstall_command: Option<String>,
    pub is_msi: bool,
}

/// The program that removes an app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Uninstaller {
    /// Product code for Windows Installer.
    Msi(String),
    Program {
        path: PathBuf,
        arguments: Option<String>,
    },
}

/// Programs that run whatever they are told. What they would do can't be checked, so those
/// apps are removed from the Windows page.
const INTERPRETERS: &[&str] = &[
    "bash.exe",
    "cmd.exe",
    "cscript.exe",
    "explorer.exe",
    "msiexec.exe",
    "mshta.exe",
    "powershell.exe",
    "pwsh.exe",
    "regsvr32.exe",
    "rundll32.exe",
    "wscript.exe",
    "wsl.exe",
];

/// The entries an app in the list came from.
pub fn entries_of<'a>(
    app: &DiscoveredApplication,
    entries: &'a [InstalledEntry],
) -> Vec<&'a InstalledEntry> {
    let name = ApplicationIdentity::normalize_display_name(&app.display_name);
    let publisher_of = |p: &Option<String>| {
        p.as_deref()
            .and_then(ApplicationIdentity::normalize_publisher)
    };
    let publisher = publisher_of(&app.publisher);
    entries
        .iter()
        .filter(|entry| {
            app.sources.contains(&entry.source)
                && (ApplicationIdentity::normalize_display_name(&entry.display_name) == name
                    || ApplicationIdentity::name_without_details(
                        &entry.display_name,
                        entry.version.as_deref(),
                    ) == name)
                && match (&publisher, publisher_of(&entry.publisher)) {
                    (Some(a), Some(b)) => *a == b,
                    _ => true,
                }
                && match (&app.version, &entry.version) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                }
        })
        .collect()
}

/// `{47D89795-2EFC-4BC5-BBF4-DE59E1059816}`.
fn is_product_code(text: &str) -> bool {
    text.strip_prefix('{')
        .and_then(|t| t.strip_suffix('}'))
        .is_some_and(|code| {
            let parts: Vec<&str> = code.split('-').collect();
            parts.iter().map(|p| p.len()).eq([8, 4, 4, 4, 12])
                && parts
                    .iter()
                    .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
        })
}

/// Splits `"C:\App\uninstall.exe" /arg` or `C:\My App\uninstall.exe /arg`.
fn split_command(command: &str, exists: &dyn Fn(&Path) -> bool) -> Option<(PathBuf, String)> {
    if let Some(rest) = command.strip_prefix('"') {
        let (program, arguments) = rest.split_once('"')?;
        return Some((PathBuf::from(program), arguments.trim().to_string()));
    }
    // Not quoted, so the spaces may belong to the path: the first part that is a program.
    let lower = command.to_ascii_lowercase();
    lower.match_indices(".exe").find_map(|(at, found)| {
        let (program, arguments) = command.split_at(at + found.len());
        let ends = arguments.is_empty() || arguments.starts_with(' ');
        (ends && exists(Path::new(program)))
            .then(|| (PathBuf::from(program), arguments.trim().to_string()))
    })
}

/// Names of the folders of a path on a local drive, or `None` for any other path.
fn local_folders(path: &Path) -> Option<Vec<String>> {
    let text = path.to_str()?;
    if text.as_bytes().get(1) != Some(&b':') || !path.is_absolute() {
        return None;
    }
    path.components()
        .filter(|c| !matches!(c, Component::Prefix(_) | Component::RootDir))
        .map(|c| match c {
            Component::Normal(name) => Some(name.to_str()?.to_lowercase()),
            _ => None,
        })
        .collect()
}

/// How to remove the app of this entry, when that can be checked.
pub fn uninstaller_of(
    entry: &InstalledEntry,
    exists: &dyn Fn(&Path) -> bool,
) -> Option<Uninstaller> {
    if entry.is_msi && is_product_code(&entry.key_name) {
        return Some(Uninstaller::Msi(entry.key_name.clone()));
    }
    let command = entry.uninstall_command.as_deref()?.trim();
    if command.chars().any(char::is_control) {
        return None;
    }
    let (path, arguments) = split_command(command, exists)?;
    let file = path.file_name()?.to_str()?.to_lowercase();
    local_folders(&path)?;
    if !file.ends_with(".exe") || INTERPRETERS.contains(&file.as_str()) || !exists(&path) {
        return None;
    }
    Some(Uninstaller::Program {
        path,
        arguments: (!arguments.is_empty()).then_some(arguments),
    })
}

/// The folder that belongs to one app only. Folders that many apps or the user's own files
/// share, such as "Program Files" or the Desktop, are not.
pub fn own_folder(location: &str) -> Option<PathBuf> {
    let path = PathBuf::from(location.trim().trim_matches('"'));
    let folders = local_folders(&path)?;
    let needed = match folders.first().map(String::as_str)? {
        "windows" => return None,
        // C:\Users\name\AppData\Local\App
        "users" => 5,
        _ => 2,
    };
    let is_shared = folders.last().is_some_and(|f| {
        matches!(
            f.as_str(),
            "common files" | "programs" | "windowsapps" | "system32" | "bin"
        )
    });
    (folders.len() >= needed && !is_shared).then_some(path)
}

/// DeskPilot doesn't offer to remove itself.
pub fn is_deskpilot(app: &DiscoveredApplication) -> bool {
    ApplicationIdentity::normalize_display_name(&app.display_name) == "deskpilot"
}

/// The app in the list that a running program belongs to: the same program, or else the only
/// app whose own folder it is in (Discord, for example, starts from a folder per version).
pub fn app_of_program<'a>(
    apps: &'a [DiscoveredApplication],
    program: &Path,
) -> Option<&'a DiscoveredApplication> {
    let program = local_folders(program)?;
    let folders = |path: &str| local_folders(Path::new(path));
    let same = |app: &&DiscoveredApplication| {
        app.target_path.as_deref().and_then(folders).as_ref() == Some(&program)
    };
    let has_arguments = |app: &DiscoveredApplication| {
        app.shortcut
            .as_ref()
            .is_some_and(|s| s.arguments.as_deref().is_some_and(|a| !a.trim().is_empty()))
    };
    if let Some(app) = apps.iter().filter(same).min_by_key(|a| has_arguments(a)) {
        return Some(app);
    }
    let mut best: Option<(usize, &DiscoveredApplication)> = None;
    let mut is_shared = false;
    for app in apps {
        let parent = app
            .target_path
            .as_deref()
            .and_then(|t| Path::new(t).parent())
            .and_then(Path::to_str);
        let depth = [app.install_location.as_deref(), parent]
            .into_iter()
            .flatten()
            .filter_map(own_folder)
            .filter_map(|folder| local_folders(&folder))
            .filter(|folder| program.len() > folder.len() && program.starts_with(folder))
            .map(|folder| folder.len())
            .max();
        let Some(depth) = depth else { continue };
        match best {
            Some((deepest, _)) if depth < deepest => {}
            Some((deepest, _)) if depth == deepest => is_shared = true,
            _ => {
                best = Some((depth, app));
                is_shared = false;
            }
        }
    }
    best.filter(|_| !is_shared).map(|(_, app)| app)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use crate::models::{AvailabilityState, ShortcutLaunch};

    fn app(name: &str, target: Option<&str>) -> DiscoveredApplication {
        DiscoveredApplication {
            id: name.to_string(),
            display_name: name.to_string(),
            publisher: None,
            version: None,
            sources: vec![DiscoverySource::RegistryHklm64],
            install_location: None,
            target_path: target.map(str::to_string),
            availability: AvailabilityState::Available,
            discovered_at: 0,
            package_aumid: None,
            shortcut: None,
            icon_path: None,
        }
    }

    fn entry(name: &str, command: Option<&str>) -> InstalledEntry {
        InstalledEntry {
            key_name: name.to_string(),
            source: DiscoverySource::RegistryHklm64,
            display_name: name.to_string(),
            publisher: None,
            version: None,
            install_location: None,
            size_bytes: None,
            uninstall_command: command.map(str::to_string),
            is_msi: false,
        }
    }

    #[test]
    fn finds_the_entry_of_an_app_by_name_publisher_and_place() {
        let mut editor = entry("Editor 2.1.0", None);
        editor.version = Some("2.1.0".to_string());
        editor.publisher = Some("Acme, Inc.".to_string());
        let entries = [editor, entry("Editor Plus", None)];
        let mut found = app("Editor", None);
        found.publisher = Some("Acme Inc".to_string());
        assert_eq!(entries_of(&found, &entries), [&entries[0]]);
        found.publisher = Some("Somebody else".to_string());
        assert!(entries_of(&found, &entries).is_empty());
        found.publisher = None;
        found.version = Some("3.0.0".to_string());
        assert!(entries_of(&found, &entries).is_empty());
        found.version = None;
        found.sources = vec![DiscoverySource::StartMenuUser];
        assert!(entries_of(&found, &entries).is_empty());
    }

    #[test]
    fn reads_uninstall_commands_with_and_without_quotes() {
        let exists = |p: &Path| p == Path::new(r"C:\My App\uninstall.exe");
        let program = |arguments: Option<&str>| {
            Some(Uninstaller::Program {
                path: PathBuf::from(r"C:\My App\uninstall.exe"),
                arguments: arguments.map(str::to_string),
            })
        };
        let read = |command: &str| uninstaller_of(&entry("x", Some(command)), &exists);
        assert_eq!(read(r#""C:\My App\uninstall.exe""#), program(None));
        assert_eq!(
            read(r#""C:\My App\uninstall.exe" /S _?=C:\My App"#),
            program(Some(r"/S _?=C:\My App"))
        );
        assert_eq!(read(r"C:\My App\uninstall.exe"), program(None));
        assert_eq!(
            read(r"C:\My App\uninstall.exe --now"),
            program(Some("--now"))
        );
    }

    #[test]
    fn refuses_commands_it_cannot_check() {
        let read = |command: &str| uninstaller_of(&entry("x", Some(command)), &|_| true);
        for command in [
            "",
            "uninstall.exe",
            r"\\server\share\uninstall.exe",
            r"C:\App\..\Windows\uninstall.exe",
            r#""C:\Windows\System32\cmd.exe" /c del x"#,
            r"C:\Windows\System32\rundll32.exe shell32.dll,Control",
            r"C:\App\uninstall.bat",
            "C:\\App\\uninstall.exe\n/S",
        ] {
            assert_eq!(read(command), None, "{command}");
        }
        assert_eq!(uninstaller_of(&entry("x", None), &|_| true), None);
        let gone = entry("x", Some(r#""C:\App\uninstall.exe""#));
        assert_eq!(uninstaller_of(&gone, &|_| false), None);
    }

    #[test]
    fn windows_installer_apps_use_their_product_code() {
        let code = "{47D89795-2EFC-4BC5-BBF4-DE59E1059816}";
        let mut msi = entry(code, Some("MsiExec.exe /I{47D89795}"));
        msi.is_msi = true;
        assert_eq!(
            uninstaller_of(&msi, &|_| false),
            Some(Uninstaller::Msi(code.to_string()))
        );
        msi.key_name = "{not a code} /quiet".to_string();
        assert_eq!(uninstaller_of(&msi, &|_| true), None);
    }

    #[test]
    fn only_measures_folders_of_one_app() {
        for shared in [
            r"C:\",
            r"C:\Windows\System32",
            r"C:\Program Files",
            r"C:\Program Files\Common Files",
            r"C:\Users\me\Desktop",
            r"C:\Users\me\AppData\Local\Programs",
            r"\\server\apps\Editor",
            "Editor",
            "",
        ] {
            assert_eq!(own_folder(shared), None, "{shared}");
        }
        for own in [
            r"C:\Program Files\Editor",
            r"D:\Games\Chess",
            r"C:\Users\me\AppData\Local\Discord",
        ] {
            assert_eq!(own_folder(own), Some(PathBuf::from(own)));
        }
    }

    #[test]
    fn a_program_belongs_to_the_app_that_starts_it() {
        let mut profile = app("Browser Work", Some(r"C:\Program Files\Browser\browser.exe"));
        profile.shortcut = Some(ShortcutLaunch {
            arguments: Some("--profile=2".to_string()),
            working_directory: None,
        });
        let apps = [
            profile,
            app("Browser", Some(r"C:\Program Files\Browser\browser.exe")),
            app(
                "Chat",
                Some(r"C:\Users\me\AppData\Local\Chat\Update.exe"),
            ),
            app("Words", Some(r"C:\Program Files\Office\words.exe")),
            app("Sheets", Some(r"C:\Program Files\Office\sheets.exe")),
        ];
        let name = |program: &str| {
            app_of_program(&apps, Path::new(program)).map(|a| a.display_name.as_str())
        };
        assert_eq!(
            name(r"c:\program files\BROWSER\browser.exe"),
            Some("Browser")
        );
        assert_eq!(
            name(r"C:\Users\me\AppData\Local\Chat\app-1.2\Chat.exe"),
            Some("Chat")
        );
        assert_eq!(name(r"C:\Program Files\Office\sheets.exe"), Some("Sheets"));
        // Shared by two apps, so it is not counted for either.
        assert_eq!(name(r"C:\Program Files\Office\helper.exe"), None);
        assert_eq!(name(r"C:\Windows\System32\notepad.exe"), None);
    }
}
