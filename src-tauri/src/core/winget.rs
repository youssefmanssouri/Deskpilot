//! Reads what winget, the package manager of Windows, prints. No Windows dependencies.

use crate::error::DomainError;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

/// The launcher shows a few results; more words find the others.
const MAX_FOUND: usize = 6;
const MAX_WORDS: usize = 80;
const MAX_ID: usize = 128;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WingetAppDto {
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
}

/// Apps shown to the user. Only these can be installed, so a page can't ask for anything else.
#[derive(Default)]
pub struct WingetStore(Mutex<HashMap<String, String>>);

impl WingetStore {
    pub fn remember(&self, apps: &[WingetAppDto]) {
        let mut known = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        known.extend(apps.iter().map(|a| (a.id.clone(), a.name.clone())));
    }

    pub fn name_of(&self, id: &str) -> Result<String, DomainError> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or_else(|| DomainError::InvalidInput("Search for this app again.".to_string()))
    }
}

/// Words that are safe to pass to winget; one starting with "-" would be read as an option.
pub fn check_words(words: &str) -> Result<&str, DomainError> {
    let words = words.trim();
    if (2..=MAX_WORDS).contains(&words.chars().count())
        && !words.starts_with('-')
        && !words.chars().any(char::is_control)
    {
        Ok(words)
    } else {
        Err(DomainError::InvalidInput(
            "Type the name of an app.".to_string(),
        ))
    }
}

/// "VideoLAN.VLC": a publisher, a dot and a name. Shortened ids end in "…" and are refused.
fn is_id(text: &str) -> bool {
    text.len() <= MAX_ID
        && text.contains('.')
        && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
}

/// Characters that take two places in a console.
fn width(c: char) -> usize {
    match c as u32 {
        0x1100..=0x115F
        | 0x2E80..=0xA4CF
        | 0xAC00..=0xD7A3
        | 0xF900..=0xFAFF
        | 0xFE30..=0xFE6F
        | 0xFF00..=0xFF60
        | 0xFFE0..=0xFFE6
        | 0x1F300..=0x1FAFF
        | 0x20000..=0x3FFFD => 2,
        _ => 1,
    }
}

/// Where each column starts, from its title. The titles are in the language of Windows.
fn column_starts(header: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut at = 0;
    let mut after_space = true;
    for c in header.chars() {
        if after_space && c != ' ' {
            starts.push(at);
        }
        after_space = c == ' ';
        at += width(c);
    }
    starts
}

fn cells(row: &str, starts: &[usize]) -> Vec<String> {
    let mut cells = vec![String::new(); starts.len()];
    let mut at = 0;
    for c in row.chars() {
        if let Some(column) = starts.iter().rposition(|start| *start <= at) {
            cells[column].push(c);
        }
        at += width(c);
    }
    cells.iter().map(|c| c.trim().to_string()).collect()
}

/// Rows of the tables: a line of titles, a line of dashes, then one app per line.
fn rows(output: &str) -> Vec<Vec<String>> {
    // A turning "-\|/" is drawn over with "\r" before the table.
    let lines: Vec<&str> = output
        .lines()
        .map(|l| l.rsplit('\r').find(|p| !p.trim().is_empty()).unwrap_or(""))
        .collect();
    let mut rows = Vec::new();
    let mut starts = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let is_rule = line.len() > 10 && line.trim_end().chars().all(|c| c == '-');
        if is_rule && i > 0 {
            starts = column_starts(lines[i - 1]);
        } else if starts.len() >= 3 {
            let row = cells(line, &starts);
            if is_id(&row[1]) {
                rows.push(row);
            }
        }
    }
    rows
}

fn app(row: &[String], version: usize) -> WingetAppDto {
    WingetAppDto {
        id: row[1].clone(),
        name: row[0].clone(),
        publisher: row[1].split('.').next().unwrap_or_default().to_string(),
        version: row.get(version).cloned().unwrap_or_default(),
    }
}

/// Results of `winget search`, the best ones first.
pub fn parse_search(output: &str, words: &str) -> Vec<WingetAppDto> {
    let words = words.to_lowercase();
    let mut found: Vec<(u8, WingetAppDto)> = rows(output)
        .iter()
        .map(|row| {
            let name = row[0].to_lowercase();
            let is_nickname = row.get(3).is_some_and(|m| {
                m.to_lowercase()
                    .strip_prefix("moniker: ")
                    .is_some_and(|m| m == words)
            });
            let rank = if name == words {
                0
            } else if is_nickname {
                1
            } else if name.starts_with(&words) {
                2
            } else if name.contains(&words) {
                3
            } else {
                4
            };
            (rank, app(row, 2))
        })
        .collect();
    found.sort_by_key(|(rank, _)| *rank);
    found.truncate(MAX_FOUND);
    found.into_iter().map(|(_, app)| app).collect()
}

/// Results of `winget upgrade`; the version is the new one.
pub fn parse_updates(output: &str) -> Vec<WingetAppDto> {
    rows(output)
        .iter()
        .filter(|row| row.get(3).is_some_and(|v| !v.is_empty()))
        .map(|row| app(row, 3))
        .collect()
}

fn size(text: &str) -> Option<f64> {
    let mut parts = text.split_whitespace();
    let amount: f64 = parts.next()?.replace(',', ".").parse().ok()?;
    let unit = match parts.next()? {
        "B" => 1.0,
        "KB" => 1024.0,
        "MB" => 1024.0 * 1024.0,
        "GB" => 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some(amount * unit)
}

/// The last progress in a piece of output: "64%" or "1024 KB / 2.00 MB".
pub fn parse_progress(output: &str) -> Option<u8> {
    output
        .split(['\r', '\n'])
        .rev()
        .find_map(|line| {
            let text = line.trim_matches(|c: char| {
                c.is_whitespace() || ('\u{2580}'..='\u{259F}').contains(&c)
            });
            if let Some(percent) = text.strip_suffix('%') {
                return percent.trim().parse::<f64>().ok();
            }
            let (done, total) = text.split_once(" / ")?;
            let (done, total) = (size(done)?, size(total)?);
            (total > 0.0).then(|| done / total * 100.0)
        })
        .map(|p| p.clamp(0.0, 100.0) as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH: &str = "\r   - \r   \\ \r                \rName             Id                 Version Match\r\n\
---------------------------------------------------\r\n\
VLC Skins        Some.Skins         1.0     Tag: vlc\r\n\
VLC media player VideoLAN.VLC       3.0.21  Moniker: vlc\r\n\
日本語 VLC       Some.Cjk           2       \r\n\
Long name of an… Publisher.Very.Lo… 1       \r\n\
Bad              --override=x       1       \r\n";

    #[test]
    fn search_puts_the_app_people_mean_first() {
        let apps = parse_search(SEARCH, "VLC");
        let ids: Vec<&str> = apps.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["VideoLAN.VLC", "Some.Skins", "Some.Cjk"]);
        assert_eq!(apps[0].name, "VLC media player");
        assert_eq!(apps[0].publisher, "VideoLAN");
        assert_eq!(apps[0].version, "3.0.21");
        assert_eq!(apps[2].name, "日本語 VLC");
        assert!(parse_search("No package found matching input criteria.", "x").is_empty());
    }

    #[test]
    fn updates_show_the_new_version() {
        let output = "Nom     ID              Version Disponible\n\
------------------------------------------\n\
Firefox Mozilla.Firefox 140.0   141.0\n\
7-Zip   7zip.7zip       24.09   25.01\n\
2 mises à niveau disponibles.\n";
        let apps = parse_updates(output);
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[1].id, "7zip.7zip");
        assert_eq!(apps[1].version, "25.01");
    }

    #[test]
    fn progress_is_the_last_one_drawn() {
        assert_eq!(
            parse_progress("\r  ███▒▒▒  1024 KB / 4.00 MB\r  ██████  2.00 MB / 4.00 MB"),
            Some(50)
        );
        assert_eq!(parse_progress("  ██████▒▒▒▒  64%\r   "), Some(64));
        assert_eq!(
            parse_progress("Downloading https://example.com/a / b"),
            None
        );
    }

    #[test]
    fn words_never_become_options_and_only_shown_apps_are_known() {
        for bad in ["", "a", "--source x", "a\nb", &"x".repeat(81)] {
            assert!(check_words(bad).is_err(), "{bad}");
        }
        assert_eq!(check_words(" vlc ").unwrap(), "vlc");
        let store = WingetStore::default();
        store.remember(&parse_search(SEARCH, "vlc"));
        assert_eq!(store.name_of("VideoLAN.VLC").unwrap(), "VLC media player");
        assert!(store.name_of("Other.App").is_err());
    }
}
