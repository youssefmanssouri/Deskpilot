import { useSyncExternalStore } from 'react';
import { deskpilotApi, type AppUpdatesDto } from './ipc';
import { APP_UPDATES_CHANGED_EVENT, onTauriEvent } from './tauriEnv';

/** Newer versions of the user's apps, as winget last answered. Shared by the sidebar and Apps. */
const none: AppUpdatesDto = { updates: [], checkedAtMs: null };
let state = none;
const listeners = new Set<() => void>();

/** Reads the last answer. This asks nobody; DeskPilot checks by itself every few hours. */
export async function loadAppUpdates(): Promise<void> {
  try {
    const next = await deskpilotApi.getAppUpdates();
    state = Array.isArray(next?.updates) ? next : none;
  } catch {
    // The last list stays.
    return;
  }
  listeners.forEach((notify) => notify());
}

/** Keeps the list current. Returns a function that stops. */
export function watchAppUpdates(): () => void {
  void loadAppUpdates();
  return onTauriEvent(APP_UPDATES_CHANGED_EVENT, () => void loadAppUpdates());
}

export function useAppUpdates(): AppUpdatesDto {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
    () => none
  );
}

export function resetAppUpdatesForTests(): void {
  state = none;
}
