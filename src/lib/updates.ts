import { useSyncExternalStore } from 'react';
import { deskpilotApi, IpcError, type UpdateCheckDto, type UpdateProgressDto } from './ipc';
import { onTauriEvent } from './tauriEnv';

/** Shared with the Rust side (commands::updates). */
export const UPDATE_PROGRESS_EVENT = 'deskpilot://update-progress';

const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = 'deskpilot.updateCheck';
const LATER_KEY = 'deskpilot.updateLater';
const LAST_VERSION_KEY = 'deskpilot.lastVersion';

export interface UpdatesState {
  /** Version of the running app, once known. */
  installed: string | null;
  /** A version newer than the running one, from the last successful check. */
  available: { version: string; sizeBytes: number; canInstall: boolean } | null;
  checkedAt: number | null;
  phase: 'idle' | 'checking' | 'downloading' | 'installing';
  receivedBytes: number;
  /** From the last check or update the user started. */
  error: string | null;
  /** The user chose "Later": no message on Home until this time. */
  laterUntil: number;
  /** DeskPilot was updated since it last ran. */
  justUpdated: boolean;
}

const initial: UpdatesState = {
  installed: null,
  available: null,
  checkedAt: null,
  phase: 'idle',
  receivedBytes: 0,
  error: null,
  laterUntil: 0,
  justUpdated: false,
};

let state = initial;
let cancelRequested = false;
const listeners = new Set<() => void>();

function set(change: Partial<UpdatesState>): void {
  state = { ...state, ...change };
  listeners.forEach((notify) => notify());
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable; the state still applies for this session.
  }
}

/** Compares "1.10.0" with "1.9.0" by number. False if either is not three numbers. */
export function isNewer(candidate: string, than: string): boolean {
  const parse = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
  const [a, b] = [parse(candidate), parse(than)];
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

/** The last answer is kept, so the message is still there after a restart without asking again. */
function readLastCheck(): { result: UpdateCheckDto; checkedAt: number } | null {
  try {
    const saved = JSON.parse(read(LAST_CHECK_KEY) ?? 'null');
    if (typeof saved?.checkedAt !== 'number' || typeof saved.result !== 'object') return null;
    // A clock that was set back must not stop the checks.
    return saved.checkedAt <= Date.now() ? saved : null;
  } catch {
    return null;
  }
}

function applyCheck(result: UpdateCheckDto, checkedAt: number): void {
  const update = result.update;
  const newer = update && state.installed && isNewer(update.version, state.installed);
  set({
    checkedAt,
    available: newer ? { ...update, canInstall: result.canInstall } : null,
  });
}

export async function checkForUpdate(automatic = false): Promise<void> {
  if (state.phase !== 'idle') return;
  set(automatic ? { phase: 'checking' } : { phase: 'checking', error: null });
  try {
    const result = await deskpilotApi.checkForUpdate(automatic);
    const checkedAt = Date.now();
    write(LAST_CHECK_KEY, JSON.stringify({ result, checkedAt }));
    applyCheck(result, checkedAt);
  } catch (err) {
    // A failed automatic check (offline, switched off) stays quiet and is tried again later.
    if (!automatic) set({ error: IpcError.fromResponse(err).message });
  } finally {
    set({ phase: 'idle' });
  }
}

/** Downloads the update and starts its installer. DeskPilot quits by itself when that works. */
export async function installUpdate(): Promise<void> {
  if (state.phase !== 'idle' || !state.available) return;
  cancelRequested = false;
  set({ phase: 'downloading', receivedBytes: 0, error: null });
  const stopListening = onTauriEvent<UpdateProgressDto>(UPDATE_PROGRESS_EVENT, onProgress);
  try {
    await deskpilotApi.installUpdate();
    set({ phase: 'installing' });
  } catch (err) {
    set({ phase: 'idle', error: cancelRequested ? null : IpcError.fromResponse(err).message });
  } finally {
    stopListening();
  }
}

export function onProgress({ receivedBytes, sizeBytes }: UpdateProgressDto): void {
  if (state.phase !== 'downloading') return;
  set({ receivedBytes, phase: receivedBytes >= sizeBytes ? 'installing' : 'downloading' });
}

export function cancelUpdate(): void {
  cancelRequested = true;
  deskpilotApi.cancelUpdate().catch(() => {});
}

/** Hides the message on Home for a day. Settings still shows the update. */
export function remindLater(): void {
  const laterUntil = Date.now() + DAY_MS;
  write(LATER_KEY, String(laterUntil));
  set({ laterUntil, error: null });
}

export function dismissUpdated(): void {
  set({ justUpdated: false });
}

/**
 * Restores the last answer and checks once a day while the app runs. Called by the main window
 * once the app version is known. Returns a function that stops the checks.
 */
export function startUpdateChecks(installed: string): () => void {
  const previous = read(LAST_VERSION_KEY);
  write(LAST_VERSION_KEY, installed);
  set({
    installed,
    laterUntil: Number(read(LATER_KEY)) || 0,
    justUpdated: state.justUpdated || (previous !== null && isNewer(installed, previous)),
  });
  const last = readLastCheck();
  if (last) applyCheck(last.result, last.checkedAt);

  const checkIfDue = () => {
    if (!state.checkedAt || Date.now() - state.checkedAt >= DAY_MS) void checkForUpdate(true);
  };
  // Leaves the first seconds to the app list and icons.
  const first = setTimeout(checkIfDue, 5_000);
  const hourly = setInterval(checkIfDue, 60 * 60 * 1000);
  return () => {
    clearTimeout(first);
    clearInterval(hourly);
  };
}

export function useUpdates(): UpdatesState {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state
  );
}

export function resetUpdatesForTests(): void {
  state = initial;
}
