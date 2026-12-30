import { useSyncExternalStore } from 'react';
import { deskpilotApi, IpcError, type UpdateCheckDto, type UpdateProgressDto } from './ipc';
import { onTauriEvent } from './tauriEnv';

/** Shared with the Rust side (commands::updates). */
export const UPDATE_PROGRESS_EVENT = 'deskpilot://update-progress';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** While DeskPilot stays open in the background. */
const CHECK_EVERY_MS = 3 * 60 * MINUTE_MS;
/** When it is opened or the user comes back to it. Avoids asking again on every click. */
const CHECK_ON_OPEN_MS = 10 * MINUTE_MS;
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
let checkingQuietly = false;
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

async function askForUpdate(automatic: boolean): Promise<void> {
  const result = await deskpilotApi.checkForUpdate(automatic);
  const checkedAt = Date.now();
  write(LAST_CHECK_KEY, JSON.stringify({ result, checkedAt }));
  applyCheck(result, checkedAt);
}

/** The check the user asked for. */
export async function checkForUpdate(): Promise<void> {
  if (state.phase !== 'idle') return;
  set({ phase: 'checking', error: null });
  try {
    await askForUpdate(false);
  } catch (err) {
    set({ error: IpcError.fromResponse(err).message });
  } finally {
    set({ phase: 'idle' });
  }
}

/** Runs unseen, so it never gets in the way of the buttons. */
export async function checkQuietly(): Promise<void> {
  if (state.phase !== 'idle' || checkingQuietly) return;
  checkingQuietly = true;
  try {
    await askForUpdate(true);
  } catch {
    // Offline or switched off. It is tried again later.
  } finally {
    checkingQuietly = false;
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
 * Restores the last answer, and checks when the app starts, when its window is opened and every
 * few hours while it runs. Called by the main window once the app version is known. Returns a function that stops the checks.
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

  const checkIfOlderThan = (age: number) => {
    if (!state.checkedAt || Date.now() - state.checkedAt >= age) void checkQuietly();
  };
  const onOpen = () => checkIfOlderThan(CHECK_ON_OPEN_MS);
  // Leaves the first seconds to the app list and icons.
  const first = setTimeout(() => {
    onOpen();
    // Closing the window keeps DeskPilot in the tray, so opening it again is not a new start.
    window.addEventListener('focus', onOpen);
  }, 5_000);
  const regular = setInterval(() => checkIfOlderThan(CHECK_EVERY_MS), 30 * MINUTE_MS);
  return () => {
    clearTimeout(first);
    clearInterval(regular);
    window.removeEventListener('focus', onOpen);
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
  checkingQuietly = false;
}
