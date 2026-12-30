/**
 * Windows Settings pages the launcher can open. Only the ID is sent to the backend, which holds
 * the matching addresses (`src-tauri/src/core/windows_settings.rs`); a Rust test keeps the two
 * lists identical, so keep one entry per line, starting with its ID.
 */
import { FR_KEYWORDS } from '../lib/fr';
import { getLanguage, t } from '../lib/i18n';

export interface SettingsPage {
  id: string;
  label: string;
  /** Extra words that also find this page. */
  keywords: string;
}

export const SETTINGS_PAGES: SettingsPage[] = [
  { id: 'home', label: 'Windows Settings', keywords: 'control panel options preferences' },
  { id: 'display', label: 'Display', keywords: 'screen monitor resolution brightness scale' },
  { id: 'night-light', label: 'Night light', keywords: 'blue warm screen' },
  { id: 'sound', label: 'Sound', keywords: 'audio volume speaker microphone headphones' },
  { id: 'notifications', label: 'Notifications', keywords: 'alerts do not disturb focus' },
  { id: 'do-not-disturb', label: 'Do not disturb', keywords: 'quiet silence notifications focus assist' },
  { id: 'power', label: 'Power and sleep', keywords: 'battery energy screen off' },
  { id: 'storage', label: 'Storage', keywords: 'disk space drive cleanup' },
  { id: 'about', label: 'About this PC', keywords: 'system specifications version name rename' },
  { id: 'bluetooth', label: 'Bluetooth and devices', keywords: 'wireless pair headset' },
  { id: 'printers', label: 'Printers and scanners', keywords: 'print scan' },
  { id: 'mouse', label: 'Mouse', keywords: 'pointer scroll cursor touchpad' },
  { id: 'keyboard', label: 'Keyboard', keywords: 'typing sticky keys' },
  { id: 'network', label: 'Network and internet', keywords: 'ethernet connection ip' },
  { id: 'wifi', label: 'Wi-Fi', keywords: 'wifi wireless internet network' },
  { id: 'vpn', label: 'VPN', keywords: 'network private' },
  { id: 'background', label: 'Background', keywords: 'wallpaper desktop picture personalization' },
  { id: 'colors', label: 'Colors', keywords: 'colours theme dark mode light accent' },
  { id: 'lock-screen', label: 'Lock screen', keywords: 'screensaver picture' },
  { id: 'taskbar', label: 'Taskbar', keywords: 'tray icons start' },
  { id: 'installed-apps', label: 'Installed apps', keywords: 'uninstall remove programs features' },
  { id: 'default-apps', label: 'Default apps', keywords: 'browser open with file type' },
  { id: 'startup-apps', label: 'Startup apps', keywords: 'boot login autostart' },
  { id: 'accounts', label: 'Your account', keywords: 'user profile picture email' },
  { id: 'sign-in', label: 'Sign-in options', keywords: 'password pin fingerprint hello login' },
  { id: 'date-time', label: 'Date and time', keywords: 'clock timezone' },
  { id: 'language', label: 'Language and region', keywords: 'keyboard layout format country' },
  { id: 'accessibility', label: 'Accessibility', keywords: 'ease of access contrast magnifier narrator' },
  { id: 'privacy', label: 'Privacy and security', keywords: 'permissions camera location' },
  { id: 'windows-update', label: 'Windows Update', keywords: 'upgrade patch' },
];

const MAX_PAGE_RESULTS = 4;

/** Lower case without accents, so "reseau" finds "Réseau". */
function plain(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

/**
 * Pages where every typed word starts a word of the label or keywords. Label matches come
 * first. A single letter would match half the list, so it finds nothing.
 */
export function matchSettingsPages(query: string): SettingsPage[] {
  const words = plain(query.trim()).split(/\s+/);
  if (query.trim().length < 2) return [];
  const french = getLanguage() === 'fr';
  const startsAll = (text: string) => {
    const own = plain(text).split(/[\s'’-]+/).concat(plain(text).split(/\s+/));
    return words.every((w) => own.some((o) => o.startsWith(w)));
  };
  const byLabel = SETTINGS_PAGES.filter((p) => startsAll(t(p.label)));
  const byKeyword = SETTINGS_PAGES.filter((p) => !byLabel.includes(p) && startsAll(`${t(p.label)} ${p.label} ${p.keywords} ${french ? (FR_KEYWORDS[p.id] ?? '') : ''}`));
  return [...byLabel, ...byKeyword].slice(0, MAX_PAGE_RESULTS);
}
