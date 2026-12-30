/**
 * Web sites the launcher can search. Only the ID and the typed words are sent to the backend,
 * which builds the address (`src-tauri/src/core/web_search.rs`) and opens it in the browser.
 * Keep one entry per line, starting with its ID: a Rust test checks that every site is known.
 */
export interface SearchSite {
  id: string;
  name: string;
  /** Typed in front of the words to search this site directly, as in "yt cats". */
  shortcut: string;
  /** Path of its 24 x 24 line icon. */
  icon: string;
}

export const GLOBE_ICON = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18';

export const SEARCH_SITES: SearchSite[] = [
  { id: 'google', name: 'Google', shortcut: 'g', icon: GLOBE_ICON },
  { id: 'youtube', name: 'YouTube', shortcut: 'yt', icon: 'M4 6h16v12H4zM10.5 9.5v5l4-2.5z' },
  { id: 'maps', name: 'Google Maps', shortcut: 'map', icon: 'M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5' },
  { id: 'wikipedia', name: 'Wikipedia', shortcut: 'w', icon: 'M5 6h14M5 12h14M5 18h9' },
  { id: 'github', name: 'GitHub', shortcut: 'gh', icon: 'm8 8-4 4 4 4M16 8l4 4-4 4' },
];

/**
 * The site and words of a query such as "yt cats". The words are empty right after the space.
 * A word the user gave to one of their own websites is theirs.
 */
export function parseShortcut(query: string, ownWords: string[] = []): { site: SearchSite; words: string } | null {
  const match = /^(\S+)\s(.*)$/s.exec(query.trimStart());
  const site = match && SEARCH_SITES.find((s) => s.shortcut === match[1].toLowerCase());
  return site && !ownWords.includes(site.shortcut) ? { site, words: match[2] } : null;
}
