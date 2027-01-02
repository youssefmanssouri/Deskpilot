import { useSyncExternalStore } from 'react';
import { deskpilotApi, type SecurityDto } from './ipc';
import { onTauriEvent, SECURITY_CHANGED_EVENT } from './tauriEnv';

/** The virus check and the harmful files it found. Shared by the sidebar and the Security page. */
let state: SecurityDto | null = null;
const listeners = new Set<() => void>();

export function setSecurity(next: SecurityDto | null | undefined): void {
  if (!Array.isArray(next?.findings)) return;
  state = next;
  listeners.forEach((notify) => notify());
}

export async function loadSecurity(): Promise<void> {
  try {
    setSecurity(await deskpilotApi.getSecurity());
  } catch {
    // What was known stays.
  }
}

/** Keeps it current. Returns a function that stops. */
export function watchSecurity(): () => void {
  void loadSecurity();
  return onTauriEvent(SECURITY_CHANGED_EVENT, () => void loadSecurity());
}

export function useSecurity(): SecurityDto | null {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
    () => null
  );
}

export function resetSecurityForTests(): void {
  state = null;
}
