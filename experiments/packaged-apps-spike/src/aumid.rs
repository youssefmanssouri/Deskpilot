//! Platform-independent helpers (unit-tested on any OS).

/// Returns true when `s` looks like a packaged-app AUMID:
/// `<PackageName>_<PublisherId>!<AppId>`
/// - PackageName: 3..=50 chars of `[A-Za-z0-9.-]`
/// - PublisherId: exactly 13 chars of `[a-z0-9]` (case-insensitive)
/// - AppId: 1..=64 chars of `[A-Za-z0-9.-_]`
pub fn is_packaged_aumid(s: &str) -> bool {
    let Some((family, app_id)) = s.split_once('!') else {
        return false;
    };
    if app_id.is_empty()
        || app_id.len() > 64
        || !app_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return false;
    }
    let Some((name, publisher_id)) = family.rsplit_once('_') else {
        return false;
    };
    let name_ok = (3..=50).contains(&name.len())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'));
    let pub_ok = publisher_id.len() == 13 && publisher_id.chars().all(|c| c.is_ascii_alphanumeric());
    name_ok && pub_ok
}

/// Package family name part of an AUMID (before `!`), lower-cased.
pub fn family_of(aumid: &str) -> Option<String> {
    aumid.split_once('!').map(|(f, _)| f.to_ascii_lowercase())
}

/// Minimal JSON string escaping (no external dependency).
pub fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn median_ms(mut v: Vec<f64>) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let m = v.len() / 2;
    if v.len().is_multiple_of(2) {
        (v[m - 1] + v[m]) / 2.0
    } else {
        v[m]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_known_inbox_aumids() {
        for a in [
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
            "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
            "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
            "Microsoft.Windows.Photos_8wekyb3d8bbwe!App",
        ] {
            assert!(is_packaged_aumid(a), "{a}");
        }
    }

    #[test]
    fn rejects_win32_and_malformed_ids() {
        for a in [
            "",
            "Microsoft.Office.WINWORD.EXE.15",           // Win32 AUMID, no '!'
            "{6D809377-6AF0-444B-8957-A3773F02200E}\\x.exe", // KNOWNFOLDER path
            "C:\\Windows\\notepad.exe",
            "Name_8wekyb3d8bbwe!",                       // empty app id
            "Name_short!App",                            // publisher id not 13
            "ab_8wekyb3d8bbwe!App",                      // name too short
            "Bad Name_8wekyb3d8bbwe!App",                // space
            "Name_8wekyb3d8bbwe!App;calc",               // injection-ish
            "!App",
        ] {
            assert!(!is_packaged_aumid(a), "{a}");
        }
    }

    #[test]
    fn family_is_lowercased() {
        assert_eq!(
            family_of("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App").as_deref(),
            Some("microsoft.windowscalculator_8wekyb3d8bbwe")
        );
        assert_eq!(family_of("nope"), None);
    }

    #[test]
    fn json_escaping() {
        assert_eq!(json_str("a\"b\\c\n"), "\"a\\\"b\\\\c\\n\"");
    }

    #[test]
    fn median() {
        assert_eq!(median_ms(vec![3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median_ms(vec![4.0, 1.0, 2.0, 3.0]), 2.5);
        assert_eq!(median_ms(vec![]), 0.0);
    }
}
