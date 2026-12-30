//! Web addresses for the quick launcher's "Search the web" results.
//!
//! The UI sends a site from this list and the typed words. The address is built here, so it
//! always starts with one of the fixed `https://` prefixes below and the words can only ever be
//! an encoded value in it. DeskPilot itself sends nothing: the address is opened by the browser.

use crate::error::DomainError;
use serde::{Deserialize, Serialize};

/// Longer addresses are refused by the Windows function that opens them.
const MAX_URL_CHARS: usize = 2000;

/// The site used for a plain web search, chosen in Settings.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SearchEngine {
    #[default]
    Google,
    Bing,
    DuckDuckGo,
}

fn url_prefix(site: &str, engine: SearchEngine, french: bool) -> Option<&'static str> {
    Some(match site {
        "web" => match engine {
            SearchEngine::Google => "https://www.google.com/search?q=",
            SearchEngine::Bing => "https://www.bing.com/search?q=",
            SearchEngine::DuckDuckGo => "https://duckduckgo.com/?q=",
        },
        "google" => "https://www.google.com/search?q=",
        "youtube" => "https://www.youtube.com/results?search_query=",
        "maps" => "https://www.google.com/maps/search/?api=1&query=",
        "wikipedia" if french => "https://fr.wikipedia.org/w/index.php?search=",
        "wikipedia" => "https://en.wikipedia.org/w/index.php?search=",
        "github" => "https://github.com/search?q=",
        _ => return None,
    })
}

/// Address that searches `site` for `words`.
pub fn search_url(
    site: &str,
    words: &str,
    engine: SearchEngine,
    french: bool,
) -> Result<String, DomainError> {
    let mut url = url_prefix(site, engine, french)
        .ok_or_else(|| DomainError::InvalidInput("Unknown search site.".to_string()))?
        .to_string();
    let words = words.trim();
    if words.is_empty() {
        return Err(DomainError::InvalidInput(
            "Type something to search for.".to_string(),
        ));
    }
    push_encoded(&mut url, words)?;
    Ok(url)
}

/// Adds `words` as an encoded value, which can't change where the address leads.
fn push_encoded(url: &mut String, words: &str) -> Result<(), DomainError> {
    for byte in words.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            url.push(char::from(byte));
        } else {
            url.push_str(&format!("%{byte:02X}"));
        }
        if url.len() > MAX_URL_CHARS {
            return Err(DomainError::InvalidInput(
                "This text is too long to search for.".to_string(),
            ));
        }
    }
    Ok(())
}

/// Where the typed words go in the address of a saved website.
pub const WORDS_MARK: &str = "{words}";

/// Checks an address the user saved. Only web pages are accepted, and [`WORDS_MARK`] only after
/// the site's name, so typed words never choose which site opens.
pub fn clean_site_url(input: &str) -> Result<String, DomainError> {
    let invalid = || {
        DomainError::InvalidInput(
            "Use the address of a web page, such as https://example.com.".to_string(),
        )
    };
    let text = input.trim();
    let url = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    let rest = ["https://", "http://"]
        .iter()
        .find_map(|scheme| {
            url.get(..scheme.len())?
                .eq_ignore_ascii_case(scheme)
                .then(|| &url[scheme.len()..])
        })
        .ok_or_else(invalid)?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host_ok = !host.is_empty()
        && !host.starts_with(['.', '-', ':'])
        && host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | ':'));
    let is_clean = !url.contains(|c: char| {
        c.is_whitespace() || c.is_control() || matches!(c, '"' | '<' | '>' | '\\' | '`')
    });
    if !host_ok || !is_clean || url.len() > MAX_URL_CHARS / 2 {
        return Err(invalid());
    }
    Ok(url)
}

/// The address of a saved website with the typed words in it. Words are ignored when the
/// address has no place for them. Without words, the part that needs them is left out.
pub fn site_url(saved: &str, words: &str) -> Result<String, DomainError> {
    let words = words.trim();
    let Some((before, after)) = saved.split_once(WORDS_MARK) else {
        return Ok(saved.to_string());
    };
    if words.is_empty() {
        // "https://shop.example/s?k={words}" opens the shop itself.
        let start = saved.find("://").map_or(0, |i| i + 3);
        let end = saved[start..]
            .find(['/', '?', '#'])
            .map_or(saved.len(), |i| start + i);
        return Ok(format!("{}/", &saved[..end]));
    }
    let mut url = before.to_string();
    push_encoded(&mut url, words)?;
    url.push_str(&after.replace(WORDS_MARK, ""));
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(site: &str, words: &str) -> Result<String, DomainError> {
        search_url(site, words, SearchEngine::Google, false)
    }

    #[test]
    fn builds_the_address_of_each_site() {
        assert_eq!(
            url("web", " how to make pancakes ").unwrap(),
            "https://www.google.com/search?q=how%20to%20make%20pancakes"
        );
        assert_eq!(
            search_url("web", "a", SearchEngine::DuckDuckGo, false).unwrap(),
            "https://duckduckgo.com/?q=a"
        );
        assert_eq!(
            search_url("wikipedia", "été", SearchEngine::Bing, true).unwrap(),
            "https://fr.wikipedia.org/w/index.php?search=%C3%A9t%C3%A9"
        );
        for site in ["web", "google", "youtube", "maps", "wikipedia", "github"] {
            assert!(url(site, "cats").unwrap().starts_with("https://"));
        }
    }

    #[test]
    fn words_cannot_change_the_address() {
        assert_eq!(
            url("google", "a&b=c#d/../\"\r\n%20").unwrap(),
            "https://www.google.com/search?q=a%26b%3Dc%23d%2F..%2F%22%0D%0A%2520"
        );
    }

    #[test]
    fn refuses_unknown_sites_and_empty_or_endless_words() {
        for (site, words) in [
            ("https://example.com", "a"),
            ("", "a"),
            ("Google", "a"),
            ("google", "   "),
        ] {
            assert!(url(site, words).is_err());
        }
        assert!(url("google", &"é".repeat(400)).is_err());
        assert!(url("google", &"a".repeat(1500)).is_ok());
    }

    /// Every site the UI offers exists here.
    #[test]
    fn knows_every_site_in_the_ui() {
        let ui = include_str!("../../../src/launcher/webSearch.ts");
        let sites: Vec<&str> = ui
            .split("{ id: '")
            .skip(1)
            .filter_map(|rest| rest.split('\'').next())
            .collect();
        assert!(sites.len() >= 5);
        for site in sites {
            assert!(url(site, "a").is_ok(), "{site}");
        }
    }

    #[test]
    fn saved_websites_are_web_pages_only() {
        assert_eq!(
            clean_site_url(" bank.example ").unwrap(),
            "https://bank.example"
        );
        assert_eq!(
            clean_site_url("http://localhost:3000/a").unwrap(),
            "http://localhost:3000/a"
        );
        for bad in [
            "",
            "https://",
            "file:///c:/windows",
            "javascript:alert(1)",
            "ms-settings://display",
            "https://{words}.example",
            "https://user@evil.example",
            "https://a.example/ b",
            "https://a.example/\"x",
        ] {
            assert!(clean_site_url(bad).is_err(), "should refuse {bad:?}");
        }
    }

    #[test]
    fn typed_words_stay_a_value_in_the_address() {
        let saved = "https://shop.example/s?k={words}&sort=new";
        assert_eq!(
            site_url(saved, "a&b=c #d/../é").unwrap(),
            "https://shop.example/s?k=a%26b%3Dc%20%23d%2F..%2F%C3%A9&sort=new"
        );
        assert_eq!(site_url(saved, " ").unwrap(), "https://shop.example/");
        assert_eq!(
            site_url("https://a.example/x", "words").unwrap(),
            "https://a.example/x"
        );
        assert!(site_url(saved, &"é".repeat(1000)).is_err());
    }
}
