import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** Event names shared with the Rust side (core::launcher). */
export const NAVIGATE_EVENT = 'deskpilot://navigate';
/** Sent when the working launcher shortcut changes by itself. */
export const SHORTCUT_CHANGED_EVENT = 'deskpilot://shortcut-changed';
export const LAUNCHER_SHOWN_EVENT = 'deskpilot://launcher-shown';
export const SETTINGS_CHANGED_EVENT = 'deskpilot://settings-changed';
export const BATCH_PROGRESS_EVENT = 'deskpilot://batch-progress';
export const INSTALL_CHANGED_EVENT = 'deskpilot://install-changed';
export const UNINSTALL_ENDED_EVENT = 'deskpilot://uninstall-ended';
export const APP_UPDATES_CHANGED_EVENT = 'deskpilot://app-updates-changed';
/** Buttons of the Windows notifications about updates. */
export const SHOW_APP_UPDATES_EVENT = 'deskpilot://show-app-updates';
export const UPDATE_NOW_EVENT = 'deskpilot://update-now';
/** A virus check moved on, or a harmful file was found or removed. */
export const SECURITY_CHANGED_EVENT = 'deskpilot://security-changed';
export const TIMERS_CHANGED_EVENT = 'deskpilot://timers-changed';

/**
 * True only inside the Tauri webview. Event and window APIs are skipped elsewhere
 * (unit tests, a plain browser preview) instead of throwing.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Subscribes to a Tauri event. Returns an unsubscribe function that is safe to call
 * immediately, even before the subscription has finished setting up.
 */
export function onTauriEvent<T>(event: string, handler: (payload: T) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  listen<T>(event, (e) => handler(e.payload))
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

/** Calls `handler(false)` when this window loses focus and `handler(true)` when it gains it. */
export function onWindowFocusChange(handler: (focused: boolean) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  getCurrentWindow()
    .onFocusChanged(({ payload }) => handler(payload))
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    unlisten?.();
  };
}
