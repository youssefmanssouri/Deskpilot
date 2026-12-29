import type { ApplicationDto } from '../lib/ipc';

/**
 * Match tiers, best first. A result's tier always decides its position before any
 * tie-breaker, so a weak fuzzy match can never outrank a real name match.
 */
export const MatchTier = {
  Alias: 0,
  Exact: 1,
  Prefix: 2,
  WordPrefix: 3,
  Acronym: 4,
  Substring: 5,
  Publisher: 6,
  Fuzzy: 7,
} as const;
export type MatchTier = (typeof MatchTier)[keyof typeof MatchTier];

/** Fuzzy (in-order letters) matching only starts at this query length. */
export const FUZZY_MIN_QUERY = 3;
/** A fuzzy match may span at most this many times the query length. */
export const FUZZY_MAX_SPAN_FACTOR = 3;

/** Lower-case and strip accents, so "é" matches "e" and "Ü" matches "u". */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Words of a display name: split on spaces/punctuation and on camelCase boundaries. */
export function nameWords(displayName: string): string[] {
  return displayName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(foldText);
}

/**
 * Length of the shortest window of `name` containing `query`'s letters in order,
 * or null when they are not all present in order.
 */
export function fuzzySpan(name: string, query: string): number | null {
  let best: number | null = null;
  for (let start = name.indexOf(query[0]); start !== -1; start = name.indexOf(query[0], start + 1)) {
    let qi = 0;
    let i = start;
    for (; i < name.length && qi < query.length; i++) {
      if (name[i] === query[qi]) qi++;
    }
    if (qi < query.length) break; // no later start can succeed either
    const span = i - start;
    if (best === null || span < best) best = span;
  }
  return best;
}

export interface SearchMatch {
  tier: MatchTier;
  /** Lower is better; only meaningful within the fuzzy tier (match span). */
  span: number;
}

/** Classifies how `app` (or its alias) matches an already-folded, non-empty `query`, or null. */
export function matchApplication(app: ApplicationDto, query: string, alias?: string): SearchMatch | null {
  const name = foldText(app.displayName);
  const foldedAlias = alias ? foldText(alias) : '';
  if (foldedAlias === query) return { tier: MatchTier.Alias, span: 0 };
  if (name === query) return { tier: MatchTier.Exact, span: 0 };
  if (name.startsWith(query) || foldedAlias.startsWith(query)) return { tier: MatchTier.Prefix, span: 0 };

  const words = nameWords(app.displayName);
  if (words.slice(1).some((w) => w.startsWith(query))) return { tier: MatchTier.WordPrefix, span: 0 };
  if (query.length >= 2 && !query.includes(' ') && words.map((w) => w[0]).join('').startsWith(query)) {
    return { tier: MatchTier.Acronym, span: 0 };
  }
  if (name.includes(query)) return { tier: MatchTier.Substring, span: 0 };

  if (app.publisher && foldText(app.publisher).includes(query)) return { tier: MatchTier.Publisher, span: 0 };

  if (query.length >= FUZZY_MIN_QUERY && !query.includes(' ')) {
    const compact = name.replace(/\s+/g, '');
    const span = fuzzySpan(compact, query);
    if (span !== null && span <= query.length * FUZZY_MAX_SPAN_FACTOR) {
      return { tier: MatchTier.Fuzzy, span };
    }
  }
  return null;
}

/**
 * Ranks applications for a search query.
 *
 * Fuzzy matches are a fallback: they are returned only when nothing matches the name or
 * publisher directly, so letters scattered across long names never pad real results.
 *
 * Order: tier (the user's own alias, exact, prefix, word prefix, acronym, substring, publisher, fuzzy), then
 * fuzzy span (tighter first), then how often the app was launched (`launchCounts`, local
 * history only), then the input order, which keeps the result stable.
 *
 * Pure: no IPC, no I/O, and the input array is not modified.
 */
export function rankApplications(
  applications: ApplicationDto[],
  searchQuery: string,
  launchCounts?: ReadonlyMap<string, number>,
  aliases?: ReadonlyMap<string, string>
): ApplicationDto[] {
  const query = foldText(searchQuery.trim()).replace(/\s+/g, ' ');
  if (!query) return applications;

  const ranked: { app: ApplicationDto; match: SearchMatch; launches: number; index: number }[] = [];
  applications.forEach((app, index) => {
    const match = matchApplication(app, query, aliases?.get(app.id));
    if (match) ranked.push({ app, match, launches: launchCounts?.get(app.id) ?? 0, index });
  });

  if (ranked.some((r) => r.match.tier !== MatchTier.Fuzzy)) {
    for (let i = ranked.length - 1; i >= 0; i--) {
      if (ranked[i].match.tier === MatchTier.Fuzzy) ranked.splice(i, 1);
    }
  }

  ranked.sort(
    (a, b) =>
      a.match.tier - b.match.tier ||
      a.match.span - b.match.span ||
      b.launches - a.launches ||
      a.index - b.index
  );
  return ranked.map((r) => r.app);
}

/** Launches per application ID, from the local launch history (one entry per app). */
export function countLaunches(
  history: ReadonlyArray<{ applicationId: string; launchCount: number }>
): Map<string, number> {
  return new Map(history.map((h) => [h.applicationId, h.launchCount]));
}
