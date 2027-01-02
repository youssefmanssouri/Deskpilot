import { applyPipOutfit } from './pipOutfit';
import type { SettingsDto, ThemePreference } from './ipc';

/** Per-window cache so the next start paints the right look before settings load. */
const THEME_CACHE_KEY = 'deskpilot.theme';
const GLASS_CACHE_KEY = 'deskpilot.glass';
const OPENING_CACHE_KEY = 'deskpilot.opening';

/**
 * Applies the theme and glass effect to the document root:
 * - data-theme="light" | "dark" forces a theme; no attribute follows Windows.
 * - data-glass="true" makes cards translucent over a coloured sky (see App.css).
 */
export function applyAppearance(
  settings: Pick<SettingsDto, 'theme' | 'glassEffect'> & Partial<Pick<SettingsDto, 'pipOutfit' | 'openingAnimation'>>,
  root: HTMLElement = document.documentElement
): void {
  applyPipOutfit(settings.pipOutfit);
  applyTheme(settings.theme, root);
  applyGlass(settings.glassEffect, root);
  cache(GLASS_CACHE_KEY, settings.glassEffect ? 'on' : 'off');
  cache(OPENING_CACHE_KEY, settings.openingAnimation === false ? 'off' : 'on');
}

/** The saved choice about the opening, which starts before the settings are loaded. */
export function isOpeningEnabled(): boolean {
  try {
    return localStorage.getItem(OPENING_CACHE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function applyTheme(theme: ThemePreference, root: HTMLElement = document.documentElement): void {
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  cache(THEME_CACHE_KEY, theme);
}

function applyGlass(on: boolean, root: HTMLElement): void {
  if (on) root.dataset.glass = 'true';
  else delete root.dataset.glass;
}

function cache(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable; the look still applies for this session.
  }
}

/** Applies the cached look, if any. Called before the first render. */
export function applyCachedAppearance(root: HTMLElement = document.documentElement): void {
  let theme: string | null = null;
  let glass: string | null = null;
  try {
    theme = localStorage.getItem(THEME_CACHE_KEY);
    glass = localStorage.getItem(GLASS_CACHE_KEY);
  } catch {
    // Ignore: uses the defaults until settings load.
  }
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  applyGlass(glass !== 'off', root);
}
