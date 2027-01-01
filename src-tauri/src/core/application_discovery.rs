use crate::core::application_identity::ApplicationIdentity;
use crate::error::DomainError;
use crate::models::application::{
    AvailabilityState, DiscoveredApplication, DiscoverySource, RawPackagedEntry,
};
use crate::platform::RawDiscoveredEntry;
use crate::security::InputGuard;
use std::path::Path;

/// Aggregated discovery result from all scanned system sources.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveryResult {
    pub applications: Vec<DiscoveredApplication>,
    pub scanned_sources: Vec<String>,
    pub partial_failures: Vec<String>,
}

/// Core domain service orchestrating Windows application discovery, normalization, and deduplication.
pub struct ApplicationDiscoveryService;

impl ApplicationDiscoveryService {
    /// Formats a clean, sanitized partial failure description that excludes all raw paths,
    /// usernames, environment variable values, and registry keys.
    pub fn format_sanitized_failure(source_label: &str, raw_reason: &str) -> String {
        let sanitized = Self::sanitize_error_text(raw_reason);
        format!("{}: {}", source_label, sanitized)
    }

    /// Strips any raw paths, usernames, or internal operating system references,
    /// returning a stable, user-safe error category.
    pub fn sanitize_error_text(raw: &str) -> String {
        let lower = raw.to_lowercase();
        if lower.contains("access is denied") || lower.contains("permission denied") {
            "Access is denied.".to_string()
        } else if lower.contains("not found") || lower.contains("does not exist") {
            "Resource not found or unavailable.".to_string()
        } else if lower.contains("environment variable") {
            "Required environment variable is not defined.".to_string()
        } else {
            "Subsystem or resource is currently inaccessible.".to_string()
        }
    }

    /// Compares two filesystem paths for equality in a platform-appropriate manner.
    ///
    /// On Windows, compares path components case-insensitively with full Unicode support,
    /// normalizes path separators (`/` vs `\`), and treats drive letters (`c:` vs `C:`) as identical.
    /// On other platforms, performs standard case-sensitive path comparison.
    pub fn paths_equal(path_a: &Path, path_b: &Path) -> bool {
        #[cfg(target_os = "windows")]
        {
            let mut comp_a = path_a.components();
            let mut comp_b = path_b.components();

            loop {
                match (comp_a.next(), comp_b.next()) {
                    (None, None) => return true,
                    (Some(ca), Some(cb)) => {
                        if !Self::components_equal_windows(&ca, &cb) {
                            return false;
                        }
                    }
                    _ => return false,
                }
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            path_a == path_b
        }
    }

    /// Compares the parent directories of two paths for equality in a platform-appropriate manner.
    pub fn path_parents_equal(path_a: &Path, path_b: &Path) -> bool {
        match (path_a.parent(), path_b.parent()) {
            (Some(pa), Some(pb)) => Self::paths_equal(pa, pb),
            (None, None) => true,
            _ => false,
        }
    }

    #[cfg(target_os = "windows")]
    fn components_equal_windows(ca: &std::path::Component, cb: &std::path::Component) -> bool {
        use std::path::{Component, Prefix};

        match (ca, cb) {
            (Component::Prefix(pa), Component::Prefix(pb)) => match (pa.kind(), pb.kind()) {
                (Prefix::Disk(da), Prefix::Disk(db))
                | (Prefix::VerbatimDisk(da), Prefix::VerbatimDisk(db))
                | (Prefix::Disk(da), Prefix::VerbatimDisk(db))
                | (Prefix::VerbatimDisk(da), Prefix::Disk(db)) => da.eq_ignore_ascii_case(&db),
                (Prefix::UNC(s_a, sh_a), Prefix::UNC(s_b, sh_b))
                | (Prefix::VerbatimUNC(s_a, sh_a), Prefix::VerbatimUNC(s_b, sh_b)) => {
                    Self::str_equal_ignore_case(
                        s_a.to_string_lossy().as_ref(),
                        s_b.to_string_lossy().as_ref(),
                    ) && Self::str_equal_ignore_case(
                        sh_a.to_string_lossy().as_ref(),
                        sh_b.to_string_lossy().as_ref(),
                    )
                }
                (Prefix::DeviceNS(d_a), Prefix::DeviceNS(d_b))
                | (Prefix::Verbatim(d_a), Prefix::Verbatim(d_b)) => Self::str_equal_ignore_case(
                    d_a.to_string_lossy().as_ref(),
                    d_b.to_string_lossy().as_ref(),
                ),
                _ => false,
            },
            (Component::RootDir, Component::RootDir)
            | (Component::CurDir, Component::CurDir)
            | (Component::ParentDir, Component::ParentDir) => true,
            (Component::Normal(oa), Component::Normal(ob)) => Self::str_equal_ignore_case(
                oa.to_string_lossy().as_ref(),
                ob.to_string_lossy().as_ref(),
            ),
            _ => false,
        }
    }

    fn str_equal_ignore_case(a: &str, b: &str) -> bool {
        a.chars()
            .flat_map(|c| c.to_lowercase())
            .eq(b.chars().flat_map(|c| c.to_lowercase()))
    }

    /// Executes full application discovery across Windows registry hives and Start Menu directories.
    pub fn discover_all() -> Result<DiscoveryResult, DomainError> {
        Self::discover_win32()
    }

    /// Like `discover_all`, optionally adding packaged (Microsoft Store / MSIX) apps returned
    /// by `scan_packaged` (the Shell `AppsFolder` scanner in production). A failure of that
    /// source is reported as a partial failure and never discards the Win32 results.
    pub fn discover_all_with_packaged<F>(
        include_packaged: bool,
        scan_packaged: F,
    ) -> Result<DiscoveryResult, DomainError>
    where
        F: FnOnce() -> Result<Vec<RawPackagedEntry>, String>,
    {
        let mut result = Self::discover_win32()?;
        Self::add_packaged_source(&mut result, include_packaged, scan_packaged);
        Ok(result)
    }

    /// Appends the packaged source to a finished Win32 discovery result.
    pub fn add_packaged_source<F>(result: &mut DiscoveryResult, include_packaged: bool, scan: F)
    where
        F: FnOnce() -> Result<Vec<RawPackagedEntry>, String>,
    {
        if !include_packaged {
            return;
        }
        let label = DiscoverySource::PackagedApps.display_label();
        result.scanned_sources.push(label.to_string());
        match scan() {
            Ok(entries) => Self::merge_packaged_entries(&mut result.applications, entries),
            Err(err) => result
                .partial_failures
                .push(Self::format_sanitized_failure(label, &err)),
        }
    }

    /// Adds packaged apps to a Win32 catalog.
    ///
    /// - Entries with an invalid AUMID or an empty name are dropped.
    /// - Duplicate AUMIDs (case-insensitive) collapse into one entry.
    /// - Packaged apps never merge with Win32 apps, even with the same display name: they are
    ///   different installations with different launch mechanisms.
    /// - The catalog keeps its deterministic name-then-ID order.
    pub fn merge_packaged_entries(
        apps: &mut Vec<DiscoveredApplication>,
        entries: Vec<RawPackagedEntry>,
    ) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut seen: std::collections::HashSet<String> = apps
            .iter()
            .filter_map(|a| a.package_aumid.as_ref().map(|x| x.to_ascii_lowercase()))
            .collect();

        for entry in entries {
            let name = entry.display_name.trim();
            let aumid = entry.aumid.trim();
            if name.is_empty() || InputGuard::validate_packaged_aumid(aumid).is_err() {
                continue;
            }
            if !seen.insert(aumid.to_ascii_lowercase()) {
                continue;
            }
            apps.push(DiscoveredApplication {
                id: ApplicationIdentity::generate_packaged_id(aumid),
                display_name: name.to_string(),
                publisher: None,
                version: None,
                sources: vec![DiscoverySource::PackagedApps],
                install_location: None,
                target_path: None,
                // Listed by the shell for this user, so it is installed and registered.
                availability: AvailabilityState::Available,
                discovered_at: now,
                package_aumid: Some(aumid.to_string()),
                shortcut: None,
                icon_path: None,
            });
        }

        apps.sort_by(|a, b| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    /// Registry and Start Menu discovery of Win32 applications.
    fn discover_win32() -> Result<DiscoveryResult, DomainError> {
        let mut raw_entries = Vec::new();
        let mut scanned_sources = Vec::new();
        let mut partial_failures = Vec::new();

        #[cfg(target_os = "windows")]
        {
            use crate::platform::WindowsApplicationScanner;
            use winreg::enums::*;

            // 1. HKLM 64-bit Registry Hive
            scanned_sources.push("Registry (HKLM 64-bit)".to_string());
            match WindowsApplicationScanner::scan_registry_hive(
                HKEY_LOCAL_MACHINE,
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
                KEY_READ | KEY_WOW64_64KEY,
                DiscoverySource::RegistryHklm64,
            ) {
                Ok(mut entries) => raw_entries.append(&mut entries),
                Err(err) => partial_failures.push(Self::format_sanitized_failure(
                    "Registry (HKLM 64-bit)",
                    &err,
                )),
            }

            // 2. HKLM 32-bit (Wow6432Node) Registry Hive
            scanned_sources.push("Registry (HKLM 32-bit)".to_string());
            match WindowsApplicationScanner::scan_registry_hive(
                HKEY_LOCAL_MACHINE,
                r"Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
                KEY_READ | KEY_WOW64_32KEY,
                DiscoverySource::RegistryHklm32,
            ) {
                Ok(mut entries) => raw_entries.append(&mut entries),
                Err(err) => partial_failures.push(Self::format_sanitized_failure(
                    "Registry (HKLM 32-bit)",
                    &err,
                )),
            }

            // 3. HKCU (Current User) Registry Hive
            scanned_sources.push("Registry (HKCU User)".to_string());
            match WindowsApplicationScanner::scan_registry_hive(
                HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
                KEY_READ,
                DiscoverySource::RegistryHkcu,
            ) {
                Ok(mut entries) => raw_entries.append(&mut entries),
                Err(err) => partial_failures
                    .push(Self::format_sanitized_failure("Registry (HKCU User)", &err)),
            }

            // 4. Common (System-wide) Start Menu Shortcuts
            if let Ok(program_data) = std::env::var("ProgramData") {
                let common_start_menu =
                    Path::new(&program_data).join(r"Microsoft\Windows\Start Menu\Programs");
                scanned_sources.push("Start Menu (Common)".to_string());
                match WindowsApplicationScanner::scan_start_menu_directory(
                    &common_start_menu,
                    DiscoverySource::StartMenuCommon,
                    3,
                ) {
                    Ok(mut entries) => raw_entries.append(&mut entries),
                    Err(err) => partial_failures
                        .push(Self::format_sanitized_failure("Start Menu (Common)", &err)),
                }
            } else {
                partial_failures.push(Self::format_sanitized_failure(
                    "Start Menu (Common)",
                    "Environment variable unavailable.",
                ));
            }

            // 5. User Start Menu Shortcuts
            if let Ok(app_data) = std::env::var("APPDATA") {
                let user_start_menu =
                    Path::new(&app_data).join(r"Microsoft\Windows\Start Menu\Programs");
                scanned_sources.push("Start Menu (User)".to_string());
                match WindowsApplicationScanner::scan_start_menu_directory(
                    &user_start_menu,
                    DiscoverySource::StartMenuUser,
                    3,
                ) {
                    Ok(mut entries) => raw_entries.append(&mut entries),
                    Err(err) => partial_failures
                        .push(Self::format_sanitized_failure("Start Menu (User)", &err)),
                }
            } else {
                partial_failures.push(Self::format_sanitized_failure(
                    "Start Menu (User)",
                    "Environment variable unavailable.",
                ));
            }
        }

        let applications = Self::process_raw_entries(raw_entries);

        Ok(DiscoveryResult {
            applications,
            scanned_sources,
            partial_failures,
        })
    }

    /// Normalizes, deduplicates, and evaluates availability for a collection of raw entries.
    ///
    /// Applies cross-source correlation, prevents false merges between different publishers
    /// or different executable binaries, and calculates a 128-bit collision-resistant identity.
    pub fn process_raw_entries(entries: Vec<RawDiscoveredEntry>) -> Vec<DiscoveredApplication> {
        let mut apps: Vec<DiscoveredApplication> = Vec::new();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        for entry in entries {
            let raw_name = match entry.raw_display_name {
                Some(name) if !name.trim().is_empty() => name.trim().to_string(),
                _ => continue, // Discard entries without valid display name
            };

            let publisher = entry
                .raw_publisher
                .filter(|p| !p.trim().is_empty())
                .map(|p| p.trim().to_string());

            let version = entry
                .raw_version
                .filter(|v| !v.trim().is_empty())
                .map(|v| v.trim().to_string());

            let install_location = entry
                .raw_install_location
                .filter(|l| !l.trim().is_empty())
                .map(|l| l.trim().to_string());

            let target_path = entry
                .raw_target_path
                .filter(|t| !t.trim().is_empty())
                .map(|t| t.trim().to_string());

            let icon_path = entry.raw_display_icon.as_deref().and_then(Self::icon_file);

            let target_hint = target_path.as_deref().or(install_location.as_deref());
            let target_basename =
                target_hint.and_then(ApplicationIdentity::extract_target_basename);

            let availability =
                Self::assess_availability(target_path.as_deref(), install_location.as_deref());

            // Search for an existing application representing the same software
            let norm_entry_name = ApplicationIdentity::normalize_display_name(&raw_name);
            let norm_entry_pub = publisher
                .as_deref()
                .and_then(ApplicationIdentity::normalize_publisher);

            let mut matched_idx = None;
            for (idx, existing) in apps.iter().enumerate() {
                // 1. Normalized display names must match
                let norm_exist_name =
                    ApplicationIdentity::normalize_display_name(&existing.display_name);
                if norm_exist_name != norm_entry_name {
                    continue;
                }

                // 2. Publisher compatibility: if both are present, they must normalize to the same value
                let norm_exist_pub = existing
                    .publisher
                    .as_deref()
                    .and_then(ApplicationIdentity::normalize_publisher);
                if let (Some(ep), Some(np)) = (&norm_exist_pub, &norm_entry_pub)
                    && ep != np
                {
                    continue; // Different publishers -> distinct software
                }

                // 3. Executable basename compatibility: if both specify an executable/stem, they must match
                let exist_hint = existing
                    .target_path
                    .as_deref()
                    .or(existing.install_location.as_deref());
                let exist_basename =
                    exist_hint.and_then(ApplicationIdentity::extract_target_basename);
                if let (Some(eb), Some(nb)) = (&exist_basename, &target_basename)
                    && eb != nb
                {
                    continue; // Different binaries -> distinct software
                }

                // 4. Distinct install path compatibility: if both have explicit target paths in different directories, do not merge
                // Uses case-insensitive Windows path comparison to prevent case-mismatch false splits
                if let (Some(et), Some(nt)) = (&existing.target_path, &target_path) {
                    let ep = Path::new(et);
                    let np = Path::new(nt);
                    if !Self::paths_equal(ep, np) && !Self::path_parents_equal(ep, np) {
                        continue; // Different installation directories -> distinct instances
                    }
                }

                // 5. Two shortcuts that start the same program with different arguments
                // (e.g. browser profiles or command prompts) open different things
                if let (Some(es), Some(ns)) = (&existing.shortcut, &entry.shortcut)
                    && es.arguments != ns.arguments
                {
                    continue;
                }

                // Matches cleanly with no conflicting publisher or binary
                matched_idx = Some(idx);
                break;
            }

            if let Some(idx) = matched_idx {
                let existing = &mut apps[idx];

                // Merge discovery sources
                if !existing.sources.contains(&entry.source) {
                    existing.sources.push(entry.source);
                }

                // Fill missing metadata deterministically
                if existing.publisher.is_none() && publisher.is_some() {
                    existing.publisher = publisher;
                }
                if existing.version.is_none() && version.is_some() {
                    existing.version = version;
                }
                if existing.install_location.is_none() && install_location.is_some() {
                    existing.install_location = install_location;
                }
                if existing.target_path.is_none() && target_path.is_some() {
                    existing.target_path = target_path;
                }
                if existing.icon_path.is_none() {
                    existing.icon_path = icon_path;
                }
                // Start the app the way its shortcut does. Registry entries have no arguments.
                if existing.shortcut.is_none() {
                    existing.shortcut = entry.shortcut;
                }

                // Merge availability
                existing.availability =
                    Self::merge_availability(existing.availability, availability);

                // Recompute canonical 128-bit identity using enriched metadata
                let enriched_hint = existing
                    .target_path
                    .as_deref()
                    .or(existing.install_location.as_deref());
                existing.id = ApplicationIdentity::generate_id(
                    &existing.display_name,
                    existing.publisher.as_deref(),
                    enriched_hint,
                );
            } else {
                let id =
                    ApplicationIdentity::generate_id(&raw_name, publisher.as_deref(), target_hint);
                apps.push(DiscoveredApplication {
                    id,
                    display_name: raw_name,
                    publisher,
                    version,
                    sources: vec![entry.source],
                    install_location,
                    target_path,
                    availability,
                    discovered_at: now,
                    package_aumid: None,
                    shortcut: entry.shortcut,
                    icon_path,
                });
            }
        }

        Self::fold_registry_names(&mut apps);
        Self::separate_ids_by_arguments(&mut apps);

        // Sort applications deterministically by display name (case-insensitive), then by ID
        apps.sort_by(|a, b| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });

        apps
    }

    /// The file of a registry `DisplayIcon` value such as `"C:\App\app.ico",0`.
    fn icon_file(raw: &str) -> Option<String> {
        let file = match raw.rsplit_once(',') {
            Some((file, index)) if index.trim().parse::<i32>().is_ok() => file,
            _ => raw,
        };
        let file = file.trim().trim_matches('"');
        (!file.is_empty()).then(|| file.to_string())
    }

    /// Merges registry entries such as "Editor 2.1.0" or "Editor (User)" into the Start menu
    /// entry "Editor" that starts the same program. The Start menu entry keeps its name and ID,
    /// which do not change with every version.
    fn fold_registry_names(apps: &mut Vec<DiscoveredApplication>) {
        let mut index = 0;
        while index < apps.len() {
            let Some(shortcut) = Self::shortcut_of_registry_entry(apps, index) else {
                index += 1;
                continue;
            };
            let registry = apps.remove(index);
            let app = &mut apps[shortcut - usize::from(shortcut > index)];
            for source in registry.sources {
                if !app.sources.contains(&source) {
                    app.sources.push(source);
                }
            }
            app.publisher = app.publisher.take().or(registry.publisher);
            app.version = app.version.take().or(registry.version);
            app.install_location = app.install_location.take().or(registry.install_location);
            app.icon_path = app.icon_path.take().or(registry.icon_path);
            app.availability = Self::merge_availability(app.availability, registry.availability);
        }
    }

    /// Index of the only Start menu entry for the same program and name as the registry entry at
    /// `index`, when that one just has a version or a similar detail added to its name.
    fn shortcut_of_registry_entry(apps: &[DiscoveredApplication], index: usize) -> Option<usize> {
        let entry = &apps[index];
        if entry.shortcut.is_some() {
            return None;
        }
        let target = Path::new(entry.target_path.as_deref()?);
        let name = ApplicationIdentity::name_without_details(
            &entry.display_name,
            entry.version.as_deref(),
        );
        if name == ApplicationIdentity::normalize_display_name(&entry.display_name) {
            return None;
        }
        let mut found = apps.iter().enumerate().filter(|(_, app)| {
            app.shortcut.is_some()
                && ApplicationIdentity::normalize_display_name(&app.display_name) == name
                && app
                    .target_path
                    .as_deref()
                    .is_some_and(|t| Self::paths_equal(Path::new(t), target))
        });
        let (shortcut, _) = found.next()?;
        found.next().is_none().then_some(shortcut)
    }

    /// Gives entries that differ only in their shortcut arguments their own IDs. Arguments are
    /// part of an ID only when needed, so an app keeps its ID when its arguments change.
    fn separate_ids_by_arguments(apps: &mut [DiscoveredApplication]) {
        let mut uses: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for app in apps.iter() {
            *uses.entry(app.id.clone()).or_default() += 1;
        }
        for app in apps.iter_mut().filter(|a| uses[&a.id] > 1) {
            if let Some(args) = app.shortcut.as_ref().and_then(|s| s.arguments.as_deref()) {
                app.id = ApplicationIdentity::generate_variant_id(&app.id, args);
            }
        }
    }

    /// Assesses whether an application's target is present, missing, unverified, or incomplete.
    pub fn assess_availability(
        target_path: Option<&str>,
        install_location: Option<&str>,
    ) -> AvailabilityState {
        if let Some(target) = target_path {
            let path = Path::new(target);
            let is_exe = path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
            if path.is_file() && is_exe {
                AvailabilityState::Available
            } else if path.exists() {
                // A document, script or folder. DeskPilot only starts `.exe` files, so calling
                // it available would promise a launch that is always refused.
                AvailabilityState::IncompleteMetadata
            } else {
                AvailabilityState::MissingTarget
            }
        } else if let Some(location) = install_location {
            if Path::new(location).is_dir() {
                AvailabilityState::Unverified
            } else {
                AvailabilityState::MissingTarget
            }
        } else {
            AvailabilityState::IncompleteMetadata
        }
    }

    /// Merges two availability states using deterministic precedence:
    /// Available > Unverified > IncompleteMetadata > MissingTarget
    pub fn merge_availability(a: AvailabilityState, b: AvailabilityState) -> AvailabilityState {
        use AvailabilityState::*;
        match (a, b) {
            (Available, _) | (_, Available) => Available,
            (Unverified, _) | (_, Unverified) => Unverified,
            (IncompleteMetadata, _) | (_, IncompleteMetadata) => IncompleteMetadata,
            (MissingTarget, MissingTarget) => MissingTarget,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_process_raw_entries_deduplication() {
        let entry1 = RawDiscoveredEntry {
            raw_display_name: Some("Google Chrome".to_string()),
            raw_publisher: Some("Google LLC".to_string()),
            raw_version: Some("156.0.0".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe".to_string(),
            ),
            source: DiscoverySource::RegistryHklm32,
            shortcut: None,
        };

        let entry2 = RawDiscoveredEntry {
            raw_display_name: Some("Google Chrome".to_string()),
            raw_publisher: None, // Start Menu shortcuts don't provide publisher
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe".to_string(),
            ),
            source: DiscoverySource::StartMenuCommon,
            shortcut: None,
        };

        let results = ApplicationDiscoveryService::process_raw_entries(vec![entry1, entry2]);
        assert_eq!(
            results.len(),
            1,
            "Must merge shortcut and registry entry for the same app"
        );
        let app = &results[0];
        assert_eq!(app.display_name, "Google Chrome");
        assert_eq!(app.publisher, Some("Google LLC".to_string()));
        assert_eq!(app.version, Some("156.0.0".to_string()));
        assert_eq!(app.sources.len(), 2);
        assert!(app.sources.contains(&DiscoverySource::RegistryHklm32));
        assert!(app.sources.contains(&DiscoverySource::StartMenuCommon));
    }

    fn shortcut_entry(name: &str, target: &str, arguments: Option<&str>) -> RawDiscoveredEntry {
        RawDiscoveredEntry {
            raw_display_name: Some(name.to_string()),
            raw_publisher: None,
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(target.to_string()),
            source: DiscoverySource::StartMenuUser,
            shortcut: Some(crate::models::application::ShortcutLaunch {
                arguments: arguments.map(str::to_string),
                working_directory: None,
            }),
        }
    }

    #[test]
    fn registry_entry_takes_over_its_shortcuts_arguments() {
        let exe = r"C:\Apps\Chat\Update.exe";
        let mut registry = shortcut_entry("Chat", exe, None);
        registry.source = DiscoverySource::RegistryHkcu;
        registry.raw_publisher = Some("Chat Inc.".to_string());
        registry.shortcut = None;
        let shortcut = shortcut_entry("Chat", exe, Some("--processStart Chat.exe"));

        let apps = ApplicationDiscoveryService::process_raw_entries(vec![registry, shortcut]);
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].publisher.as_deref(), Some("Chat Inc."));
        assert_eq!(
            apps[0].shortcut.as_ref().unwrap().arguments.as_deref(),
            Some("--processStart Chat.exe")
        );
    }

    #[test]
    fn shortcuts_with_different_arguments_stay_separate_with_stable_ids() {
        let exe = r"C:\Windows\System32\cmd.exe";
        let plain = shortcut_entry("Prompt", exe, None);
        let one = shortcut_entry("Prompt", exe, Some("/k one.bat"));
        let two = shortcut_entry("Prompt", exe, Some("/k two.bat"));

        let ids = |entries: Vec<RawDiscoveredEntry>| {
            let mut ids: Vec<String> = ApplicationDiscoveryService::process_raw_entries(entries)
                .into_iter()
                .map(|a| a.id)
                .collect();
            ids.sort();
            ids
        };
        let forward = ids(vec![plain.clone(), one.clone(), two.clone()]);
        let mut unique = forward.clone();
        unique.dedup();
        assert_eq!(unique.len(), 3);
        assert_eq!(forward, ids(vec![two, one.clone(), plain.clone()]));
        // Alone, an entry keeps the ID it has always had.
        assert_eq!(ids(vec![one]), ids(vec![plain]));
    }

    fn registry_entry(name: &str, version: &str, target: &str) -> RawDiscoveredEntry {
        RawDiscoveredEntry {
            raw_display_name: Some(name.to_string()),
            raw_publisher: Some("Contoso".to_string()),
            raw_version: Some(version.to_string()),
            raw_install_location: None,
            raw_display_icon: Some(format!("{target},0")),
            raw_target_path: Some(target.to_string()),
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        }
    }

    #[test]
    fn a_version_in_the_registry_name_does_not_list_the_app_twice() {
        let exe = r"C:\Apps\Editor\Editor.exe";
        let shortcut = shortcut_entry("Editor", exe, None);
        let id = ApplicationDiscoveryService::process_raw_entries(vec![shortcut.clone()])[0]
            .id
            .clone();
        for name in ["Editor 2.1.0", "Editor version 2.1.0", "Editor (User)"] {
            let registry = registry_entry(name, "2.1.0", exe);
            let apps = ApplicationDiscoveryService::process_raw_entries(vec![
                registry,
                shortcut.clone(),
                shortcut.clone(),
            ]);
            assert_eq!(apps.len(), 1, "{name}");
            assert_eq!(apps[0].display_name, "Editor");
            // Pins and history of the Start menu entry still belong to it.
            assert_eq!(apps[0].id, id);
            assert_eq!(apps[0].publisher.as_deref(), Some("Contoso"));
            assert_eq!(apps[0].version.as_deref(), Some("2.1.0"));
            assert_eq!(apps[0].sources.len(), 2);
        }
    }

    #[test]
    fn similar_names_of_other_programs_stay_separate() {
        let shortcut = shortcut_entry("Editor", r"C:\Apps\Editor\Editor.exe", None);
        for (name, target) in [
            ("Editor 2.1.0", r"C:\Apps\Editor 2\Editor.exe"),
            ("Editor Tools", r"C:\Apps\Editor\Editor.exe"),
            ("Editor 3", r"C:\Apps\Editor\Editor.exe"),
        ] {
            let entries = vec![registry_entry(name, "2.1.0", target), shortcut.clone()];
            let apps = ApplicationDiscoveryService::process_raw_entries(entries);
            assert_eq!(apps.len(), 2, "{name}");
        }
    }

    #[test]
    fn reads_the_file_of_a_display_icon() {
        for (raw, file) in [
            (r"C:\App\app.ico", Some(r"C:\App\app.ico")),
            (r#""C:\App\app.exe",-101"#, Some(r"C:\App\app.exe")),
            (r"C:\A, B\app.ico", Some(r"C:\A, B\app.ico")),
            (r#" "" "#, None),
        ] {
            let found = ApplicationDiscoveryService::icon_file(raw);
            assert_eq!(found.as_deref(), file, "{raw}");
        }
    }

    #[test]
    fn only_programs_count_as_available() {
        let dir = std::env::temp_dir().join(format!("deskpilot-avail-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = |name: &str| {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            ApplicationDiscoveryService::assess_availability(file.to_str(), None)
        };
        assert_eq!(state("a.EXE"), AvailabilityState::Available);
        assert_eq!(state("a.msc"), AvailabilityState::IncompleteMetadata);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_path_comparison_case_insensitivity() {
        assert!(ApplicationDiscoveryService::paths_equal(
            Path::new(r"C:\Program Files\App\app.exe"),
            Path::new(r"c:\program files\app\app.exe")
        ));
        assert!(ApplicationDiscoveryService::paths_equal(
            Path::new(r"C:/Program Files/App/app.exe"),
            Path::new(r"c:\program files\app\app.exe")
        ));
        assert!(ApplicationDiscoveryService::paths_equal(
            Path::new(r"C:\Programme\ÜberTool.exe"),
            Path::new(r"c:\programme\übertool.exe")
        ));
        assert!(!ApplicationDiscoveryService::paths_equal(
            Path::new(r"C:\App1\app.exe"),
            Path::new(r"C:\App2\app.exe")
        ));
        assert!(ApplicationDiscoveryService::path_parents_equal(
            Path::new(r"C:\Program Files\App\app.exe"),
            Path::new(r"c:\program files\app\other.exe")
        ));
        assert!(!ApplicationDiscoveryService::path_parents_equal(
            Path::new(r"C:\App1\app.exe"),
            Path::new(r"C:\App2\app.exe")
        ));
    }

    #[test]
    fn test_cross_source_merging_different_path_casing() {
        let entry_reg = RawDiscoveredEntry {
            raw_display_name: Some("Visual Studio Code".to_string()),
            raw_publisher: Some("Microsoft Corporation".to_string()),
            raw_version: Some("1.99.1".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Program Files\Microsoft VS Code\Code.exe".to_string()),
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        };

        let entry_shortcut = RawDiscoveredEntry {
            raw_display_name: Some("Visual Studio Code".to_string()),
            raw_publisher: None,
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            // Different drive-letter casing and folder casing
            raw_target_path: Some(r"c:\program files\microsoft vs code\code.exe".to_string()),
            source: DiscoverySource::StartMenuUser,
            shortcut: None,
        };

        let results =
            ApplicationDiscoveryService::process_raw_entries(vec![entry_reg, entry_shortcut]);
        assert_eq!(
            results.len(),
            1,
            "Observations with different path casing must merge into a single application"
        );
        assert_eq!(results[0].sources.len(), 2);
    }

    #[test]
    fn test_different_installation_directories_do_not_merge() {
        let entry1 = RawDiscoveredEntry {
            raw_display_name: Some("Python".to_string()),
            raw_publisher: Some("Python Software Foundation".to_string()),
            raw_version: Some("3.11".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Python311\python.exe".to_string()),
            source: DiscoverySource::RegistryHklm64,
            shortcut: None,
        };

        let entry2 = RawDiscoveredEntry {
            raw_display_name: Some("Python".to_string()),
            raw_publisher: Some("Python Software Foundation".to_string()),
            raw_version: Some("3.12".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Python312\python.exe".to_string()),
            source: DiscoverySource::RegistryHklm64,
            shortcut: None,
        };

        let results = ApplicationDiscoveryService::process_raw_entries(vec![entry1, entry2]);
        assert_eq!(
            results.len(),
            2,
            "Distinct installation directories must remain separate applications"
        );
        assert_ne!(results[0].id, results[1].id);
    }

    #[test]
    fn test_unicode_path_deduplication() {
        let entry1 = RawDiscoveredEntry {
            raw_display_name: Some("Editor".to_string()),
            raw_publisher: None,
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Programme\ÜberApp\App.exe".to_string()),
            source: DiscoverySource::RegistryHklm64,
            shortcut: None,
        };

        let entry2 = RawDiscoveredEntry {
            raw_display_name: Some("Editor".to_string()),
            raw_publisher: None,
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"c:\programme\überapp\app.exe".to_string()),
            source: DiscoverySource::StartMenuCommon,
            shortcut: None,
        };

        let results = ApplicationDiscoveryService::process_raw_entries(vec![entry1, entry2]);
        assert_eq!(
            results.len(),
            1,
            "Unicode paths differing only in casing must merge"
        );
    }

    #[test]
    fn test_partial_failure_sanitization_scrubs_usernames_and_paths() {
        let synthetic_user_err = r#"Inaccessible directory: "C:\Users\JohnDoe\AppData\Roaming\Microsoft\Windows\Start Menu": Access is denied."#;
        let sanitized = ApplicationDiscoveryService::format_sanitized_failure(
            "Start Menu (User)",
            synthetic_user_err,
        );
        assert_eq!(sanitized, "Start Menu (User): Access is denied.");
        assert!(!sanitized.contains("JohnDoe"));
        assert!(!sanitized.contains("Users"));
        assert!(!sanitized.contains(r"C:\"));
        assert!(!sanitized.contains("AppData"));

        let synthetic_registry_err = r#"Inaccessible registry key Software\Microsoft\Windows\CurrentVersion\Uninstall: Not found."#;
        let sanitized_reg = ApplicationDiscoveryService::format_sanitized_failure(
            "Registry (HKLM 64-bit)",
            synthetic_registry_err,
        );
        assert_eq!(
            sanitized_reg,
            "Registry (HKLM 64-bit): Resource not found or unavailable."
        );
        assert!(!sanitized_reg.contains(r"Software\Microsoft"));
        assert!(!sanitized_reg.contains("CurrentVersion"));
        assert!(!sanitized_reg.contains("Uninstall"));
    }

    #[test]
    fn test_process_raw_entries_different_publishers() {
        let entry_a = RawDiscoveredEntry {
            raw_display_name: Some("Terminal".to_string()),
            raw_publisher: Some("Company Alpha".to_string()),
            raw_version: Some("1.0".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: None,
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        };

        let entry_b = RawDiscoveredEntry {
            raw_display_name: Some("Terminal".to_string()),
            raw_publisher: Some("Company Beta".to_string()),
            raw_version: Some("2.0".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: None,
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        };

        let results = ApplicationDiscoveryService::process_raw_entries(vec![entry_a, entry_b]);
        assert_eq!(results.len(), 2, "Different publishers must not merge");
        assert_ne!(results[0].id, results[1].id);
    }

    #[test]
    fn test_process_raw_entries_same_publisher_different_executables() {
        let entry_teams = RawDiscoveredEntry {
            raw_display_name: Some("Client".to_string()),
            raw_publisher: Some("Microsoft Corporation".to_string()),
            raw_version: Some("1.0".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Apps\Teams\teams.exe".to_string()),
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        };

        let entry_word = RawDiscoveredEntry {
            raw_display_name: Some("Client".to_string()),
            raw_publisher: Some("Microsoft Corporation".to_string()),
            raw_version: Some("2.0".to_string()),
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: Some(r"C:\Apps\Office\winword.exe".to_string()),
            source: DiscoverySource::RegistryHkcu,
            shortcut: None,
        };

        let results =
            ApplicationDiscoveryService::process_raw_entries(vec![entry_teams, entry_word]);
        assert_eq!(
            results.len(),
            2,
            "Different executables from same publisher must not merge"
        );
        assert_ne!(results[0].id, results[1].id);
    }

    #[test]
    fn test_discards_entries_without_display_name() {
        let invalid = RawDiscoveredEntry {
            raw_display_name: None,
            raw_publisher: Some("Publisher".to_string()),
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: None,
            source: DiscoverySource::RegistryHklm64,
            shortcut: None,
        };

        let whitespace_only = RawDiscoveredEntry {
            raw_display_name: Some("   ".to_string()),
            raw_publisher: None,
            raw_version: None,
            raw_install_location: None,
            raw_display_icon: None,
            raw_target_path: None,
            source: DiscoverySource::RegistryHklm64,
            shortcut: None,
        };

        let results =
            ApplicationDiscoveryService::process_raw_entries(vec![invalid, whitespace_only]);
        assert!(results.is_empty());
    }

    #[test]
    fn test_availability_merging_precedence() {
        assert_eq!(
            ApplicationDiscoveryService::merge_availability(
                AvailabilityState::Available,
                AvailabilityState::MissingTarget
            ),
            AvailabilityState::Available
        );
        assert_eq!(
            ApplicationDiscoveryService::merge_availability(
                AvailabilityState::MissingTarget,
                AvailabilityState::Unverified
            ),
            AvailabilityState::Unverified
        );
        assert_eq!(
            ApplicationDiscoveryService::merge_availability(
                AvailabilityState::IncompleteMetadata,
                AvailabilityState::MissingTarget
            ),
            AvailabilityState::IncompleteMetadata
        );
    }

    fn pkg(name: &str, aumid: &str) -> RawPackagedEntry {
        RawPackagedEntry {
            display_name: name.to_string(),
            aumid: aumid.to_string(),
        }
    }

    fn win32(name: &str) -> DiscoveredApplication {
        DiscoveredApplication {
            id: ApplicationIdentity::generate_id(name, None, Some(r"C:\Program Files\X\x.exe")),
            display_name: name.to_string(),
            publisher: None,
            version: None,
            sources: vec![DiscoverySource::StartMenuCommon],
            install_location: None,
            target_path: Some(r"C:\Program Files\X\x.exe".to_string()),
            availability: AvailabilityState::Available,
            discovered_at: 1,
            package_aumid: None,
            shortcut: None,
            icon_path: None,
        }
    }

    const CALC: &str = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    const TERMINAL: &str = "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App";

    #[test]
    fn packaged_entries_are_added_as_available_with_their_aumid() {
        let mut apps = vec![];
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![pkg("Calculator", CALC)],
        );
        assert_eq!(apps.len(), 1);
        let app = &apps[0];
        assert_eq!(app.package_aumid.as_deref(), Some(CALC));
        assert_eq!(app.availability, AvailabilityState::Available);
        assert_eq!(app.sources, vec![DiscoverySource::PackagedApps]);
        assert!(app.target_path.is_none());
        assert_eq!(app.id, ApplicationIdentity::generate_packaged_id(CALC));
    }

    #[test]
    fn duplicate_aumids_collapse_case_insensitively() {
        let mut apps = vec![];
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![
                pkg("Calculator", CALC),
                pkg("Calculator", &CALC.to_lowercase()),
            ],
        );
        assert_eq!(apps.len(), 1);
        // A second scan merged into an existing catalog adds nothing new either.
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![pkg("Calculator", CALC)],
        );
        assert_eq!(apps.len(), 1);
    }

    #[test]
    fn invalid_or_nameless_packaged_entries_are_dropped() {
        let mut apps = vec![];
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![
                pkg("   ", CALC),
                pkg("Notepad", r"C:\Windows\notepad.exe"),
                pkg("Word", "Microsoft.Office.WINWORD.EXE.15"),
                pkg("Evil", "Name_8wekyb3d8bbwe!App;calc"),
            ],
        );
        assert!(apps.is_empty());
    }

    #[test]
    fn packaged_apps_never_merge_with_same_named_win32_apps() {
        let mut apps = vec![win32("Calculator")];
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![pkg("Calculator", CALC)],
        );
        assert_eq!(apps.len(), 2);
        assert_ne!(apps[0].id, apps[1].id);
        assert_eq!(apps.iter().filter(|a| a.package_aumid.is_some()).count(), 1);
    }

    #[test]
    fn merged_catalog_stays_sorted_by_name() {
        let mut apps = vec![win32("Zoom"), win32("Firefox")];
        apps.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        ApplicationDiscoveryService::merge_packaged_entries(
            &mut apps,
            vec![pkg("Terminal", TERMINAL), pkg("Calculator", CALC)],
        );
        let names: Vec<_> = apps.iter().map(|a| a.display_name.as_str()).collect();
        assert_eq!(names, vec!["Calculator", "Firefox", "Terminal", "Zoom"]);
    }

    #[test]
    fn packaged_source_is_opt_in_and_failures_are_partial() {
        let base = || DiscoveryResult {
            applications: vec![win32("Firefox")],
            scanned_sources: vec![],
            partial_failures: vec![],
        };

        let mut off = base();
        ApplicationDiscoveryService::add_packaged_source(&mut off, false, || {
            panic!("scanner must not run when the setting is off")
        });
        assert_eq!(off, base());

        let mut on = base();
        ApplicationDiscoveryService::add_packaged_source(&mut on, true, || {
            Ok(vec![pkg("Calculator", CALC)])
        });
        assert_eq!(on.applications.len(), 2);
        assert_eq!(on.scanned_sources, vec!["Packaged apps".to_string()]);

        let mut failed = base();
        ApplicationDiscoveryService::add_packaged_source(&mut failed, true, || {
            Err("AppsFolder unavailable (0x80004005).".to_string())
        });
        assert_eq!(failed.applications.len(), 1, "Win32 results must survive");
        assert_eq!(failed.partial_failures.len(), 1);
    }

    #[test]
    fn packaged_ids_are_stable_and_distinct_from_win32_ids() {
        let a = ApplicationIdentity::generate_packaged_id(CALC);
        assert_eq!(
            a,
            ApplicationIdentity::generate_packaged_id(&CALC.to_uppercase())
        );
        assert_eq!(a.len(), 36);
        assert!(a.starts_with("app_"));
        assert_ne!(a, ApplicationIdentity::generate_packaged_id(TERMINAL));
        assert_ne!(
            a,
            ApplicationIdentity::generate_id("Calculator", None, None)
        );
    }
}
