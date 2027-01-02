import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { deskpilotApi, type OpenWindowDto } from './ipc';

/** What happens when an app that is already open is opened again. */
export const WHEN_OPEN = ['ask', 'switch', 'again'] as const;
export type WhenOpen = (typeof WHEN_OPEN)[number];

/** Kept in the windows' shared storage, so the launcher follows it too. */
const STORAGE_KEY = 'deskpilot.when-open';
const listeners = new Set<() => void>();

export function getWhenOpen(): WhenOpen {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return WHEN_OPEN.find((w) => w === saved) ?? 'ask';
  } catch {
    return 'ask';
  }
}

export function setWhenOpen(choice: WhenOpen): void {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Without storage DeskPilot keeps asking.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export const useWhenOpen = (): WhenOpen => useSyncExternalStore(subscribe, getWhenOpen);

export type OpenApps = ReadonlyMap<string, OpenWindowDto[]>;

/** Windows per app of the list, front to back. */
export function groupByApp(windows: readonly OpenWindowDto[]): OpenApps {
  const byApp = new Map<string, OpenWindowDto[]>();
  for (const window of windows) {
    if (!window.applicationId) continue;
    const list = byApp.get(window.applicationId);
    if (list) list.push(window);
    else byApp.set(window.applicationId, [window]);
  }
  return byApp;
}

const LOOK_EVERY_MS = 4000;

/** The apps that are open now. Looks again while `isShown`, and when the window gets the focus. */
export function useOpenApps(isShown: boolean): { openApps: OpenApps; look: () => void } {
  const [windows, setWindows] = useState<OpenWindowDto[]>([]);
  const look = useCallback(() => {
    void deskpilotApi
      .listOpenWindows()
      .then((next) => {
        const list = Array.isArray(next) ? next : [];
        // The same answer keeps the same list, so nothing is drawn again.
        setWindows((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!isShown) return;
    look();
    const timer = setInterval(() => document.visibilityState === 'visible' && look(), LOOK_EVERY_MS);
    window.addEventListener('focus', look);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', look);
    };
  }, [isShown, look]);
  return { openApps: useMemo(() => groupByApp(windows), [windows]), look };
}
