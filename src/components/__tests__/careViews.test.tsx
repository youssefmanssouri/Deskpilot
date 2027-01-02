// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BatteryUseDto, SecurityDto, SettingsDto } from '../../lib/ipc';
import { resetSecurityForTests } from '../../lib/security';
import { BatteryView, rankApps } from '../BatteryView';
import { AutoCloseCard, RemindersCard } from '../CareCards';
import { SecurityView, threatKind } from '../SecurityView';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
let answers: Record<string, unknown>;

beforeEach(() => {
  answers = {};
  resetSecurityForTests();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    const answer = answers[command];
    if (answer instanceof Error) throw { code: 'OPERATION_FAILED', message: answer.message };
    return answer ?? null;
  });
});
afterEach(cleanup);

describe('Security page', () => {
  const nothing: SecurityDto = { check: null, findings: [], lastCheck: null, isLiveProtectionOn: true };
  const bad = { id: 7, name: 'game.exe', folder: 'Downloads', threat: 'Trojan:Win32/Wacatac.B!ml', isInside: false };
  const open = async (security: SecurityDto) => {
    answers.get_security = security;
    await act(async () => void render(<SecurityView />));
  };

  it('starts a quick check and shows each place while it runs', async () => {
    await open(nothing);
    expect(screen.getByText(/Live protection is on/)).toBeTruthy();
    answers.start_quick_check = {
      ...nothing,
      check: {
        kind: 'quick', isRunning: true, wasStopped: false, error: null,
        places: [
          { kind: 'runningApps', name: '', state: 'clean', harmful: 0 },
          { kind: 'folder', name: 'Downloads', state: 'harmful', harmful: 2 },
          { kind: 'usb', name: 'E:', state: 'checking', harmful: 0 },
          { kind: 'folder', name: 'Documents', state: 'waiting', harmful: 0 },
        ],
      },
    } satisfies SecurityDto;
    await click('Quick check');
    expect(screen.getByText('2 of 4 places checked')).toBeTruthy();
    expect(screen.getByText('Pip is checking: USB drive (E:). You can keep using your PC.')).toBeTruthy();
    expect(screen.getByText('2 harmful files')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Whole PC' }) as HTMLButtonElement).disabled).toBe(true);
    answers.stop_check = nothing;
    await click('Stop');
    expect(calls('stop_check')).toHaveLength(1);
  });

  it('removes a harmful file only after it was confirmed', async () => {
    await open({ ...nothing, findings: [bad] });
    expect(screen.getByText('Trojan, found in Downloads. Don’t open it.')).toBeTruthy();
    await click('Remove');
    expect(calls('remove_harmful_file')).toEqual([]);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('deletes the file for good');
    answers.remove_harmful_file = nothing;
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' })));
    expect(calls('remove_harmful_file')).toEqual([{ id: 7, confirmed: true }]);
    expect(screen.getByRole('status').textContent).toBe('game.exe is removed.');
    expect(screen.queryByText('game.exe')).toBeNull();
  });

  it('offers Windows Security when the file could not be removed', async () => {
    await open({ ...nothing, findings: [{ ...bad, isInside: true }] });
    expect(screen.getByText(/Trojan inside this file/)).toBeTruthy();
    await click('Remove');
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toContain('for good');
    answers.remove_harmful_file = new Error('No.');
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' })));
    expect(screen.getByRole('alert').textContent).toBe('No.');
    await click('Open Windows Security');
    expect(calls('open_windows_security')).toHaveLength(1);
  });

  it('never says all is well when the check failed or was not complete', async () => {
    const check: NonNullable<SecurityDto['check']> = {
      kind: 'quick', isRunning: false, wasStopped: false, error: null,
      places: [{ kind: 'folder', name: 'Desktop', state: 'partly', harmful: 0 }],
    };
    await open({ ...nothing, check: { ...check, error: 'Defender is off.' }, isLiveProtectionOn: false });
    expect(screen.getByText('The check didn’t work')).toBeTruthy();
    expect(screen.getByText(/Live protection is off/)).toBeTruthy();
    cleanup();
    await open({ ...nothing, check });
    expect(screen.getByText('Not everything could be checked.')).toBeTruthy();
    expect(screen.queryByText('Ready for take-off')).toBeNull();
  });

  it('stops warning about a place once its harmful files are dealt with', async () => {
    const check: NonNullable<SecurityDto['check']> = {
      kind: 'quick', isRunning: false, wasStopped: false, error: null,
      places: [{ kind: 'folder', name: 'Downloads', state: 'harmful', harmful: 1 }],
    };
    await open({ ...nothing, check, findings: [bad] });
    expect(screen.getByText('1 harmful file')).toBeTruthy();
    cleanup();
    await open({ ...nothing, check });
    expect(screen.queryByText('1 harmful file')).toBeNull();
    expect(screen.getByText('Dealt with')).toBeTruthy();
    expect(screen.getByText('Everything that was found is dealt with.')).toBeTruthy();
  });

  it('names threats in plain words', () => {
    expect(threatKind('Ransom:Win32/Foo')).toBe('Ransomware');
    expect(threatKind('PUADlManager:Win32/Foo')).toBe('Unwanted app');
    expect(threatKind('Something:New/Foo')).toBe('Harmful file');
  });
});

describe('Battery page', () => {
  const app = (id: string, used: number[], isOpen = false) => ({ applicationId: id, name: id.toUpperCase(), used, isOpen });
  const use: BatteryUseDto = {
    isEnabled: true,
    battery: { percent: 62, pluggedIn: false, minutesLeft: 170 },
    apps: [
      app('a', [900, 0, 0, 0, 0, 0, 100]),
      app('b', [0, 0, 0, 0, 0, 0, 300], true),
      { applicationId: null, name: null, used: [0, 0, 0, 0, 0, 0, 600], isOpen: false },
    ],
  };
  const open = async (next: BatteryUseDto) => {
    answers.get_battery_use = next;
    answers.get_screen_time = { isEnabled: true, apps: [{ applicationId: 'b', seconds: [0, 0, 0, 0, 0, 0, 3600] }] };
    await act(async () => void render(<BatteryView />));
  };

  it('ranks apps for today and for the week, with Windows last', () => {
    expect(rankApps(use.apps, 'today').map((a) => [a.name, a.share, a.charge])).toEqual([
      ['B', 30, 3], ['A', 10, 1], [null, 60, 6],
    ]);
    expect(rankApps(use.apps, 'week').map((a) => a.name)).toEqual(['A', 'B', null]);
    expect(rankApps([], 'week')).toEqual([]);
  });

  it('shows the thirstiest app and asks it to close', async () => {
    await open(use);
    expect(screen.getByText('62%, about 2h 50m left')).toBeTruthy();
    expect(screen.getByText('B used the most today: 30% of what was used.')).toBeTruthy();
    expect(screen.getByText('1h 00m in front')).toBeTruthy();
    expect(screen.getByText('Only in the background')).toBeTruthy();
    await click('Close B');
    expect(calls('close_application')).toEqual([{ applicationId: 'b' }]);
    fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
    expect(screen.getAllByRole('listitem')[0].textContent).toContain('A');
  });

  it('explains an empty list, a PC without a battery, and when it is off', async () => {
    await open({ ...use, apps: [] });
    expect(screen.getByText(/Unplug the PC/)).toBeTruthy();
    cleanup();
    await open({ isEnabled: false, battery: null, apps: [] });
    expect(screen.getByText('This PC has no battery')).toBeTruthy();
    expect(screen.getByText(/This is off/)).toBeTruthy();
  });
});

describe('Settings for unused apps and reminders', () => {
  const settings = {
    autoClose: false, autoCloseHours: 4, keptOpen: ['b'], storageAlerts: true, storageAlertPercent: 10,
    batteryUse: true, batteryAlerts: true, checkDownloads: true,
  } as unknown as SettingsDto;

  it('shows the choices only after closing apps is turned on', async () => {
    const onChange = vi.fn();
    answers.set_auto_close = { ...settings, autoClose: true };
    answers.list_applications = [{ id: 'a', displayName: 'Alpha' }, { id: 'b', displayName: 'Beta' }];
    const view = render(<AutoCloseCard settings={settings} onChange={onChange} />);
    expect(screen.queryByText('Always keep open')).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole('switch')));
    expect(calls('set_auto_close')).toEqual([{ enabled: true }]);
    await act(async () => view.rerender(<AutoCloseCard settings={onChange.mock.calls[0][0]} onChange={onChange} />));
    expect(screen.getByRole('radio', { name: '4 hours' }).getAttribute('aria-checked')).toBe('true');
    await act(async () => void fireEvent.click(screen.getByRole('radio', { name: '8 hours' })));
    expect(calls('set_auto_close_hours')).toEqual([{ hours: 8 }]);
    await act(async () => void fireEvent.change(screen.getByRole('combobox', { name: 'Add app' }), { target: { value: 'a' } }));
    await click('Take out Beta');
    expect(calls('set_app_kept_open')).toEqual([
      { applicationId: 'a', kept: true },
      { applicationId: 'b', kept: false },
    ]);
  });

  it('changes the reminders', async () => {
    answers.set_storage_alert_percent = settings;
    await act(async () => void render(<RemindersCard settings={settings} onChange={() => {}} />));
    await act(async () => void fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } }));
    expect(calls('set_storage_alert_percent')).toEqual([{ percent: 5 }]);
    await act(async () => void fireEvent.click(screen.getByRole('switch', { name: 'Check new downloads' })));
    expect(calls('set_check_downloads')).toEqual([{ enabled: false }]);
    cleanup();
    render(<RemindersCard settings={{ ...settings, batteryUse: false }} onChange={() => {}} />);
    expect((screen.getByRole('switch', { name: 'An app drains the battery' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
