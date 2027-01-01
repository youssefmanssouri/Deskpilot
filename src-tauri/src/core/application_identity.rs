use sha2::{Digest, Sha256};
use std::path::Path;

/// Deterministic Application Identity Generator.
///
/// Implements stable, collision-resistant identity generation for Windows applications.
/// IDs remain identical across discovery runs as long as the underlying application
/// identity (publisher, display name, target executable) remains constant.
pub struct ApplicationIdentity;

impl ApplicationIdentity {
    /// Generates a stable, 128-bit collision-resistant application ID formatted as `app_<32-hex-chars>`.
    ///
    /// The algorithm uses SHA-256 over a normalized canonical key seed:
    /// - If publisher, directory discriminator, and target are present: `pub:<norm_publisher>:dir:<norm_dir>:exe:<norm_exe>:app:<norm_name>`
    /// - If publisher and target are present: `pub:<norm_publisher>:exe:<norm_exe>:app:<norm_name>`
    /// - If publisher is present, target is absent: `pub:<norm_publisher>:app:<norm_name>`
    /// - If publisher is absent, directory and target are present: `dir:<norm_dir>:exe:<norm_exe>:app:<norm_name>`
    /// - If publisher is absent, target is present: `exe:<norm_exe>:app:<norm_name>`
    /// - Otherwise: `bare:app:<norm_name>`
    pub fn generate_id(
        display_name: &str,
        publisher: Option<&str>,
        target_path: Option<&str>,
    ) -> String {
        let norm_name = Self::normalize_display_name(display_name);
        let norm_pub = publisher.and_then(Self::normalize_publisher);
        let norm_exe = target_path.and_then(Self::extract_target_basename);
        let norm_dir = target_path.and_then(Self::extract_parent_stem);

        let seed = match (&norm_pub, &norm_dir, &norm_exe) {
            (Some(p), Some(dir), Some(exe)) if !p.is_empty() && !exe.is_empty() && dir != exe => {
                format!("pub:{}:dir:{}:exe:{}:app:{}", p, dir, exe, norm_name)
            }
            (Some(p), _, Some(exe)) if !p.is_empty() && !exe.is_empty() => {
                format!("pub:{}:exe:{}:app:{}", p, exe, norm_name)
            }
            (Some(p), _, _) if !p.is_empty() => {
                format!("pub:{}:app:{}", p, norm_name)
            }
            (None, Some(dir), Some(exe)) if !exe.is_empty() && dir != exe => {
                format!("dir:{}:exe:{}:app:{}", dir, exe, norm_name)
            }
            (None, _, Some(exe)) if !exe.is_empty() => {
                format!("exe:{}:app:{}", exe, norm_name)
            }
            _ => {
                format!("bare:app:{}", norm_name)
            }
        };

        let mut hasher = Sha256::new();
        hasher.update(seed.as_bytes());
        let hash = hasher.finalize();

        // Take the first 16 bytes (32 hex characters = 128 bits of cryptographic entropy)
        let hex_id: String = hash[..16].iter().map(|b| format!("{:02x}", b)).collect();
        format!("app_{}", hex_id)
    }

    /// Stable ID for a packaged app, derived only from its AppUserModelID (case-insensitive).
    ///
    /// Uses its own `pkg:` seed namespace, so it can never collide with a Win32 app's ID
    /// even when both share a display name.
    pub fn generate_packaged_id(aumid: &str) -> String {
        let seed = format!("pkg:{}", aumid.trim().to_ascii_lowercase());
        let mut hasher = Sha256::new();
        hasher.update(seed.as_bytes());
        let hash = hasher.finalize();
        let hex_id: String = hash[..16].iter().map(|b| format!("{:02x}", b)).collect();
        format!("app_{}", hex_id)
    }

    /// ID for an entry that shares `base_id` with another one but starts it with other arguments.
    pub fn generate_variant_id(base_id: &str, arguments: &str) -> String {
        let hash = Sha256::digest(format!("variant:{base_id}:args:{arguments}").as_bytes());
        let hex_id: String = hash[..16].iter().map(|b| format!("{:02x}", b)).collect();
        format!("app_{}", hex_id)
    }

    /// Normalizes display name by trimming, lowercasing, and collapsing whitespace.
    pub fn normalize_display_name(name: &str) -> String {
        name.split_whitespace()
            .collect::<Vec<&str>>()
            .join(" ")
            .to_lowercase()
    }

    /// The normalized name without what installers add to it: the app's own version, "(User)" or
    /// "(x64)". "Editor 2.1.0" with version 2.1.0 becomes "editor".
    pub fn name_without_details(name: &str, version: Option<&str>) -> String {
        const DETAILS: &[&str] = &[" (user)", " (x64)", " (x86)", " (64-bit)", " (32-bit)"];

        let version = version
            .map(Self::normalize_display_name)
            .filter(|v| v.starts_with(|c: char| c.is_ascii_digit()));
        let mut short = Self::normalize_display_name(name);
        loop {
            let length = short.len();
            for detail in DETAILS {
                if let Some(rest) = short.strip_suffix(detail) {
                    short = rest.to_string();
                }
            }
            if let Some(rest) = version.as_deref().and_then(|v| short.strip_suffix(v))
                && let Some(rest) = rest.strip_suffix(" v").or(rest.strip_suffix(' '))
            {
                short = rest.strip_suffix(" version").unwrap_or(rest).to_string();
            }
            if short.len() == length {
                return short;
            }
        }
    }

    /// Normalizes publisher string by trimming, lowercasing, and stripping corporate legal suffixes.
    pub fn normalize_publisher(pub_name: &str) -> Option<String> {
        let trimmed = pub_name.trim();
        if trimmed.is_empty() {
            return None;
        }

        let mut lowered = trimmed.to_lowercase();

        // Strip common corporate legal suffixes to ensure cross-source parity
        const SUFFIXES: &[&str] = &[
            ", inc.",
            " inc.",
            ", inc",
            " inc",
            ", llc.",
            " llc.",
            ", llc",
            " llc",
            ", corp.",
            " corp.",
            ", corp",
            " corp",
            ", corporation",
            " corporation",
            ", gmbh",
            " gmbh",
            ", pte. ltd.",
            " pte. ltd.",
            ", co., ltd.",
            " co., ltd.",
            ", co., ltd",
            " co., ltd",
            ", ltd.",
            " ltd.",
            ", ltd",
            " ltd",
            ", s.a.",
            " s.a.",
            ", s.r.o.",
            " s.r.o.",
            ", sarl",
            " sarl",
            ", pty ltd",
            " pty ltd",
            ", plc",
            " plc",
        ];

        let mut matched = true;
        while matched {
            matched = false;
            let current = lowered.trim().trim_end_matches([',', '.', ';']).trim();
            for suffix in SUFFIXES {
                if let Some(stripped) = current.strip_suffix(suffix) {
                    lowered = stripped.to_string();
                    matched = true;
                    break;
                }
            }
        }

        let normalized = lowered
            .trim()
            .trim_end_matches([',', '.', ';'])
            .split_whitespace()
            .collect::<Vec<&str>>()
            .join(" ");

        if normalized.is_empty() {
            None
        } else {
            Some(normalized)
        }
    }

    /// Extracts and normalizes the target executable basename or directory stem.
    ///
    /// Correctly parses quoted paths, command-line arguments, switches, and trailing slashes.
    pub fn extract_target_basename(raw_path: &str) -> Option<String> {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return None;
        }

        // 1. Isolate the executable/file path from command line arguments
        let clean_path = if let Some(unquoted) = trimmed.strip_prefix('"') {
            // Find the closing quote
            if let Some(end_idx) = unquoted.find('"') {
                &unquoted[..end_idx]
            } else {
                trimmed.trim_matches('"')
            }
        } else {
            // If unquoted, check if common executable extensions exist followed by a delimiter
            // ASCII-only lowercasing keeps byte offsets identical to `trimmed`, so the
            // index found below is safe to use on `trimmed`. Full Unicode lowercasing can
            // change byte lengths (e.g. "İ" is 2 bytes, its lowercase is 3) and panic.
            let lowered = trimmed.to_ascii_lowercase();
            let mut cut_idx = None;

            for ext in &[".exe", ".cmd", ".bat", ".msi"] {
                if let Some(pos) = lowered.find(ext) {
                    let end_pos = pos + ext.len();
                    // Must be at the end of string or followed by whitespace/delimiter
                    if end_pos == trimmed.len()
                        || trimmed.as_bytes()[end_pos].is_ascii_whitespace()
                        || trimmed.as_bytes()[end_pos] == b','
                    {
                        cut_idx = Some(end_pos);
                        break;
                    }
                }
            }

            if let Some(idx) = cut_idx {
                &trimmed[..idx]
            } else {
                // If no executable extension found, check if it's a directory path or single token
                trimmed.trim_end_matches(['\\', '/'])
            }
        };

        let clean_path = clean_path.trim().trim_end_matches(['\\', '/']);
        if clean_path.is_empty() {
            return None;
        }

        // 2. Extract basename from path
        Path::new(clean_path)
            .file_name()
            .and_then(|f| f.to_str())
            .map(|name| name.trim().to_lowercase())
            .filter(|name| !name.is_empty())
    }

    /// Extracts and normalizes the immediate parent directory stem if the path references an executable file.
    pub fn extract_parent_stem(raw_path: &str) -> Option<String> {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return None;
        }

        let clean_path = if let Some(unquoted) = trimmed.strip_prefix('"') {
            if let Some(end_idx) = unquoted.find('"') {
                &unquoted[..end_idx]
            } else {
                trimmed.trim_matches('"')
            }
        } else {
            // ASCII-only lowercasing keeps byte offsets identical to `trimmed`, so the
            // index found below is safe to use on `trimmed`. Full Unicode lowercasing can
            // change byte lengths (e.g. "İ" is 2 bytes, its lowercase is 3) and panic.
            let lowered = trimmed.to_ascii_lowercase();
            let mut cut_idx = None;

            for ext in &[".exe", ".cmd", ".bat", ".msi"] {
                if let Some(pos) = lowered.find(ext) {
                    let end_pos = pos + ext.len();
                    if end_pos == trimmed.len()
                        || trimmed.as_bytes()[end_pos].is_ascii_whitespace()
                        || trimmed.as_bytes()[end_pos] == b','
                    {
                        cut_idx = Some(end_pos);
                        break;
                    }
                }
            }

            if let Some(idx) = cut_idx {
                &trimmed[..idx]
            } else {
                trimmed.trim_end_matches(['\\', '/'])
            }
        };

        let p = Path::new(clean_path.trim().trim_end_matches(['\\', '/']));
        if p.extension().is_some() {
            p.parent()
                .and_then(|parent| parent.file_name())
                .and_then(|f| f.to_str())
                .map(|name| name.trim().to_lowercase())
                .filter(|name| !name.is_empty())
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_identity_determinism_and_entropy() {
        let id1 = ApplicationIdentity::generate_id(
            "Google Chrome",
            Some("Google LLC"),
            Some(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        );
        let id2 = ApplicationIdentity::generate_id(
            "Google Chrome",
            Some("Google LLC"),
            Some(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        );
        assert_eq!(id1, id2);
        assert!(id1.starts_with("app_"));
        // "app_" (4) + 32 hex chars = 36 chars (128 bits)
        assert_eq!(id1.len(), 36);
        assert!(
            id1[4..].chars().all(|c| c.is_ascii_hexdigit()),
            "ID must be valid hexadecimal"
        );
    }

    #[test]
    fn test_identity_differentiation_by_publisher() {
        let id_google = ApplicationIdentity::generate_id("Browser", Some("Google"), None);
        let id_mozilla = ApplicationIdentity::generate_id("Browser", Some("Mozilla"), None);
        assert_ne!(id_google, id_mozilla);
    }

    #[test]
    fn test_identity_differentiation_same_publisher_different_executables() {
        // Multiple distinct tools from the same publisher must not collide
        let id_teams = ApplicationIdentity::generate_id(
            "Client",
            Some("Microsoft Corporation"),
            Some(r"C:\Program Files\Microsoft\Teams\teams.exe"),
        );
        let id_office = ApplicationIdentity::generate_id(
            "Client",
            Some("Microsoft Corporation"),
            Some(r"C:\Program Files\Microsoft\Office\winword.exe"),
        );
        assert_ne!(
            id_teams, id_office,
            "Distinct executables from the same publisher must have distinct IDs"
        );
    }

    #[test]
    fn test_identity_differentiation_multiple_editions_or_installs() {
        let id_py311 = ApplicationIdentity::generate_id(
            "Python",
            Some("Python Software Foundation"),
            Some(r"C:\Users\user\AppData\Local\Programs\Python311\"),
        );
        let id_py312 = ApplicationIdentity::generate_id(
            "Python",
            Some("Python Software Foundation"),
            Some(r"C:\Users\user\AppData\Local\Programs\Python312\"),
        );
        assert_ne!(
            id_py311, id_py312,
            "Different edition install folders must produce distinct IDs"
        );
    }

    #[test]
    fn test_publisher_normalization_cross_source() {
        let id_llc = ApplicationIdentity::generate_id("Chrome", Some("Google LLC"), None);
        let id_inc = ApplicationIdentity::generate_id("Chrome", Some("Google, Inc."), None);
        let id_bare = ApplicationIdentity::generate_id("Chrome", Some("Google"), None);
        assert_eq!(id_llc, id_inc);
        assert_eq!(id_llc, id_bare);
    }

    #[test]
    fn test_whitespace_and_case_insensitivity() {
        let id1 = ApplicationIdentity::generate_id(
            "  Visual Studio   Code  ",
            Some("Microsoft Corporation"),
            Some(r#""C:\Program Files\Microsoft VS Code\Code.exe" --profile default"#),
        );
        let id2 = ApplicationIdentity::generate_id(
            "visual studio code",
            Some("microsoft corp."),
            Some(r#"C:\Program Files\Microsoft VS Code\code.exe"#),
        );
        assert_eq!(id1, id2);
    }

    #[test]
    fn test_non_ascii_before_extension_does_not_panic() {
        // Registry values are controlled by installers. "İ" is 2 bytes in UTF-8 but its
        // Unicode lowercase is 3, which used to shift offsets and panic on slicing.
        for raw in [
            r"C:\İİİİ.exe",
            r"C:\İİİİ\app.exe -x",
            r"C:\Ünïcødé İ\tool.exe,0",
        ] {
            let _ = ApplicationIdentity::extract_target_basename(raw);
            let _ = ApplicationIdentity::extract_parent_stem(raw);
            let _ = ApplicationIdentity::generate_id("App", Some("Pub"), Some(raw));
        }
        // Forward slashes are path separators on every platform this test runs on.
        assert_eq!(
            ApplicationIdentity::extract_target_basename("C:/İİİİ/App.exe -x").as_deref(),
            Some("app.exe")
        );
        assert_eq!(
            ApplicationIdentity::extract_parent_stem("C:/İİİİ/App.exe -x").as_deref(),
            Some("i̇i̇i̇i̇")
        );
    }

    #[test]
    fn test_target_basename_extraction_robustness() {
        // Quoted with trailing arguments
        let extracted =
            ApplicationIdentity::extract_target_basename(r#""C:\Program Files\App\app.exe" -arg"#);
        assert_eq!(extracted, Some("app.exe".to_string()));

        // Quoted with spaces and no arguments
        let extracted_clean =
            ApplicationIdentity::extract_target_basename(r#""C:\Program Files\App\test.exe""#);
        assert_eq!(extracted_clean, Some("test.exe".to_string()));

        // Unquoted with switches
        let extracted_unquoted_switches = ApplicationIdentity::extract_target_basename(
            r#"C:\Tools\client.exe /silent /norestart"#,
        );
        assert_eq!(extracted_unquoted_switches, Some("client.exe".to_string()));

        // Directory with trailing slash
        let extracted_dir =
            ApplicationIdentity::extract_target_basename(r#"C:\Program Files\Python312\"#);
        assert_eq!(extracted_dir, Some("python312".to_string()));

        // Empty or whitespace
        assert_eq!(ApplicationIdentity::extract_target_basename(""), None);
        assert_eq!(ApplicationIdentity::extract_target_basename("   "), None);
    }
}
