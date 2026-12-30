import { useSyncExternalStore } from 'react';

export type SkyPeriod = 'morning' | 'day' | 'evening' | 'night';

export function getSkyPeriod(now: Date): SkyPeriod {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'day';
  if (h >= 18 && h < 22) return 'evening';
  return 'night';
}

/** A sky colours the window background, buttons and charts. Colours are in App.css. */
export const SKIES = ['aurora', 'sunset', 'ocean', 'violet', 'mono'] as const;
export type Sky = (typeof SKIES)[number];
/** "auto" follows the time of day, like Pip's sky. */
export type SkyPreference = Sky | 'auto';

const SKY_BY_PERIOD: Record<SkyPeriod, Sky> = {
  morning: 'sunset',
  day: 'ocean',
  evening: 'violet',
  night: 'aurora',
};

export function resolveSky(preference: SkyPreference, now: Date): Sky {
  return preference === 'auto' ? SKY_BY_PERIOD[getSkyPeriod(now)] : preference;
}

/** Decorative only, so it is kept in the windows' shared storage and not in the settings file. */
const STORAGE_KEY = 'deskpilot.sky';
const listeners = new Set<() => void>();

function readPreference(): SkyPreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return SKIES.find((s) => s === saved) ?? 'auto';
  } catch {
    return 'auto';
  }
}

let preference = readPreference();

export function applySky(now: Date = new Date(), root: HTMLElement = document.documentElement): void {
  const sky = resolveSky(preference, now);
  if (root.dataset.sky !== sky) root.dataset.sky = sky;
}

export function setSkyPreference(next: SkyPreference): void {
  preference = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable; the choice still applies for this session.
  }
  applySky();
  listeners.forEach((notify) => notify());
}

export function useSkyPreference(): SkyPreference {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => preference
  );
}

/** Applies the sky and keeps it current. Called once per window, before the first render. */
export function startSky(): void {
  applySky();
  setInterval(() => applySky(), 60_000);
  // The other window changed the sky.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    preference = readPreference();
    applySky();
    listeners.forEach((notify) => notify());
  });
  // The background only moves while the window is in use, so it costs nothing behind other apps.
  const setIdle = () => document.documentElement.toggleAttribute('data-idle', !document.hasFocus());
  window.addEventListener('focus', setIdle);
  window.addEventListener('blur', setIdle);
  setIdle();
}
