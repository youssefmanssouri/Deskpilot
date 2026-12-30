// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { UpdateCard } from '../UpdateCard';
import { SettingsView } from '../SettingsView';
import { checkQuietly, isNewer, onProgress, resetUpdatesForTests, startUpdateChecks } from '../../lib/updates';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const upToDate = { update: null, canInstall: true };
const newer = { update: { version: '0.9.0', sizeBytes: 4_800_000 }, canInstall: true };
const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd);
const backend = (answers: Record<string, () => unknown>) =>
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => answers[cmd]?.());
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

let stop: (() => void) | null = null;
const start = (version = '0.8.0') => act(async () => void (stop = startUpdateChecks(version)));

describe('in-app updates', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ now: new Date('2026-12-30T10:00:00') });
    localStorage.clear();
    resetUpdatesForTests();
  });
  afterEach(() => {
    stop?.();
    cleanup();
    vi.useRealTimers();
  });

  it('compares versions by number', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.8.0', '0.8.0')).toBe(false);
    expect(isNewer('0.7.9', '0.8.0')).toBe(false);
    expect(isNewer('0.9.0-beta', '0.8.0')).toBe(false);
  });

  it('checks shortly after start, then every few hours, and remembers the answer', async () => {
    backend({ check_for_update: () => newer });
    render(<UpdateCard onHome />);
    await start();
    expect(calls('check_for_update')).toHaveLength(0);
    await wait(5_000);
    expect(calls('check_for_update').map(([, a]) => a)).toEqual([{ automatic: true }]);
    expect(screen.getByText('DeskPilot 0.9.0 is ready')).toBeDefined();
    expect(screen.getByText('You have 0.8.0. Small download, 4.8 MB.')).toBeDefined();

    stop?.();
    resetUpdatesForTests();
    await start();
    expect(screen.getByText('DeskPilot 0.9.0 is ready')).toBeDefined();
    // Just checked, so starting again does not ask again at once.
    await wait(5_000);
    expect(calls('check_for_update')).toHaveLength(1);
    await wait(2 * HOUR);
    expect(calls('check_for_update')).toHaveLength(1);
    await wait(1.5 * HOUR);
    expect(calls('check_for_update')).toHaveLength(2);
  });

  it('finds a version published after an earlier check, on the next start or when the window is opened', async () => {
    const answers = [upToDate, upToDate, newer];
    backend({ check_for_update: () => answers.shift() ?? newer });
    render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    expect(calls('check_for_update')).toHaveLength(1);

    stop?.();
    resetUpdatesForTests();
    await wait(HOUR);
    await start();
    await wait(5_000);
    expect(calls('check_for_update')).toHaveLength(2);

    // Clicking back and forth does not ask again and again.
    const openWindow = () => act(async () => void window.dispatchEvent(new Event('focus')));
    await openWindow();
    await openWindow();
    expect(calls('check_for_update')).toHaveLength(2);
    await wait(15 * 60 * 1000);
    expect(screen.queryByText('DeskPilot 0.9.0 is ready')).toBeNull();
    await openWindow();
    expect(screen.getByText('DeskPilot 0.9.0 is ready')).toBeDefined();
  });

  it('Update now works while an automatic check is running', async () => {
    let checks = 0;
    backend({ check_for_update: () => (++checks === 1 ? newer : new Promise(() => {})), install_update: () => undefined });
    render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    await wait(15 * 60 * 1000);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(checks).toBe(2);
    await click('Update now');
    expect(calls('install_update')).toHaveLength(1);
  });

  it('shows nothing when up to date or when an automatic check fails', async () => {
    backend({ check_for_update: () => ({ update: null, canInstall: true }) });
    const { container } = render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    expect(container.textContent).toBe('');
    backend({ check_for_update: () => { throw { code: 'UNAVAILABLE', message: 'offline' }; } });
    await act(() => checkQuietly());
    expect(container.textContent).toBe('');
  });

  it('Later hides the message for a day', async () => {
    backend({ check_for_update: () => newer });
    const { container } = render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    await click('Later');
    expect(container.textContent).toBe('');
    await wait(DAY + 60 * 60 * 1000);
    expect(screen.getByText('DeskPilot 0.9.0 is ready')).toBeDefined();
  });

  it('shows progress on every view, can be cancelled, and cancelling is not an error', async () => {
    let fail: (e: unknown) => void = () => {};
    backend({
      check_for_update: () => newer,
      install_update: () => new Promise((_, reject) => (fail = reject)),
      cancel_update: () => fail({ code: 'OPERATION_FAILED', message: 'The update was cancelled.' }),
    });
    const { rerender } = render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    await click('Update now');
    rerender(<UpdateCard onHome={false} />);
    act(() => onProgress({ receivedBytes: 2_400_000, sizeBytes: 4_800_000 }));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText('2.4 of 4.8 MB. You can keep using DeskPilot.')).toBeDefined();
    await click('Cancel');
    rerender(<UpdateCard onHome />);
    expect(screen.getByRole('button', { name: 'Update now' })).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains a failed update and allows another try', async () => {
    const message = "The downloaded update didn't match the published one, so it was not installed.";
    backend({ check_for_update: () => newer, install_update: () => { throw { code: 'OPERATION_FAILED', message }; } });
    render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    await click('Update now');
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('button', { name: 'Update now' })).toBeDefined();
  });

  it('a standalone copy opens the download page instead of installing', async () => {
    backend({ check_for_update: () => ({ ...newer, canInstall: false }) });
    render(<UpdateCard onHome />);
    await start();
    await wait(5_000);
    await click('Open download page');
    expect(calls('open_release_page')[0][1]).toEqual({ version: '0.9.0' });
    expect(calls('install_update')).toHaveLength(0);
  });

  it('says once that DeskPilot was updated, but not on a first install', async () => {
    const { container } = render(<UpdateCard onHome />);
    await start('0.8.0');
    expect(container.textContent).toBe('');
    stop?.();
    await start('0.9.0');
    expect(screen.getByText('DeskPilot is now 0.9.0')).toBeDefined();
    await click('Got it');
    expect(container.textContent).toBe('');
  });

  it('Settings can check by hand, reports a failure, and switch the automatic checks off', async () => {
    const settings = { theme: 'system', launcherShortcutLabel: '', shortcutRegistered: true, startupStatus: { state: 'disabled' }, language: 'system', checkUpdates: true };
    const message = "DeskPilot couldn't check for updates. Check your internet connection and try again.";
    backend({
      get_settings: () => settings,
      set_check_updates: () => ({ ...settings, checkUpdates: false }),
      check_for_update: () => { throw { code: 'UNAVAILABLE', message }; },
    });
    render(<SettingsView />);
    await start();
    await click('Check now');
    expect(calls('check_for_update')[0][1]).toEqual({ automatic: false });
    expect(screen.getByRole('alert').textContent).toBe(message);
    backend({ check_for_update: () => ({ update: null, canInstall: true }), set_check_updates: () => ({ ...settings, checkUpdates: false }) });
    await click('Check now');
    expect(screen.getByText(/You’re up to date/)).toBeDefined();
    const toggle = screen.getByRole('switch', { name: 'Check for updates' });
    await act(async () => void fireEvent.click(toggle));
    expect(calls('set_check_updates')[0][1]).toEqual({ enabled: false });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });
});
