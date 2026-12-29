/**
 * Interface language. English texts are the keys, so the code stays readable and a text without
 * a translation still shows in English. French lives in `fr.ts`; a test checks it is complete.
 */
import { useSyncExternalStore } from 'react';
import { FR } from './fr';

export type Language = 'en' | 'fr';
/** The saved choice: follow Windows, or one language. */
export type LanguagePreference = 'system' | Language;

/** Per-window cache so the next start uses the right language before settings load. */
const LANGUAGE_CACHE_KEY = 'deskpilot.language';
const listeners = new Set<() => void>();
let current: Language = 'en';

/** WebView2 reports the Windows display language. */
function systemLanguage(): Language {
  return typeof navigator !== 'undefined' && /^fr\b/i.test(navigator.language) ? 'fr' : 'en';
}

export function getLanguage(): Language {
  return current;
}

export function applyLanguage(preference: LanguagePreference | undefined): void {
  const next = preference === 'en' || preference === 'fr' ? preference : systemLanguage();
  try {
    localStorage.setItem(LANGUAGE_CACHE_KEY, preference ?? 'system');
  } catch {
    // Storage can be unavailable; the language still applies for this session.
  }
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  if (next === current) return;
  current = next;
  listeners.forEach((notify) => notify());
}

/** Applies the cached choice. Called before the first render. */
export function applyCachedLanguage(): void {
  let cached: string | null = null;
  try {
    cached = localStorage.getItem(LANGUAGE_CACHE_KEY);
  } catch {
    // Ignore: follows Windows until settings load.
  }
  applyLanguage(cached === 'en' || cached === 'fr' ? cached : 'system');
}

/** Re-renders the component, and everything it renders, when the language changes. */
export function useLanguage(): Language {
  return useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, getLanguage);
}

function fill(text: string, values: ReadonlyArray<string | number>): string {
  return text.replace(/\{(\d)\}/g, (hole, index) => String(values[Number(index)] ?? hole));
}

/** Translates `text` and fills in `{0}`, `{1}`… */
export function t(text: string, ...values: Array<string | number>): string {
  return fill(current === 'fr' ? (FR[text] ?? text) : text, values);
}

/**
 * Translates a finished sentence from the backend, including ones with values in them: the
 * English pattern is matched and its values are carried over.
 */
export function translateMessage(message: string): string {
  if (current === 'en') return message;
  if (FR[message]) return FR[message];
  for (const [pattern, translation] of Object.entries(FR)) {
    // Patterns that are mostly a value ("{0} free") would match unrelated sentences.
    if (!pattern.includes('{0}') || pattern.length < 30) continue;
    const parts = pattern.split(/\{\d\}/);
    const order = [...pattern.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1]));
    const source = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([^\\n]{1,80}?)');
    const match = new RegExp(`^${source}$`).exec(message);
    if (!match) continue;
    const values: string[] = [];
    order.forEach((index, i) => (values[index] = match[i + 1]));
    return fill(translation, values);
  }
  return message;
}

/** Locale for dates and numbers: French when French is chosen, otherwise the one Windows uses. */
export function formatLocale(): string | undefined {
  return current === 'fr' ? 'fr' : undefined;
}

/** French writes 1,5 Go and 12 % where English writes 1.5 GB and 12%. */
export function localizeQuantity(text: string): string {
  if (current === 'en') return text;
  return text.replace(/(\d)\.(\d)/g, '$1,$2').replace(/\b([KMGT]?)B\b/, '$1o').replace(/(\d)%/, '$1\u00a0%');
}
