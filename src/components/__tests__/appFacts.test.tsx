// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import App from '../../App';
import { applyLanguage } from '../../lib/i18n';
import { resetAppUpdatesForTests } from '../../lib/appUpdates';
import type { AppUpdateDto, ApplicationDto } from '../../lib/ipc';
import { ApplicationCatalog, sortApplications } from '../ApplicationCatalog';
import { setPipEnabled } from '../pipRules';
import { formatScreenTime, pipOnScreenTime, weekDayNames } from '../screenTime';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** What the page listens to, so a test can play Windows. */
const handlers = new Map<string, Set<(e: { payload: unknown }) => void>>();
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (e: { payload: unknown }) => void) => {
    if (!handlers.has(name)) handlers.set(name, new Set());
    handlers.get(name)!.add(handler);
    return () => handlers.get(name)!.delete(handler);
  },
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));
const emit = (name: string, payload: unknown = null) =>
  act(async () => handlers.get(`deskpilot://${name}`)?.forEach((h) => h({ payload })));

const MB = 1024 * 1024;
const id = (n: number) => `app_${String(n).padStart(32, '0')}`;
const make = (n: number, displayName: string): ApplicationDto => ({
  id: id(n),
  displayName,
  publisher: 'Contoso',
  sources: ['Start Menu (User)'],
  availability: 'Available',
  isInstalled: true,
});
const [alpha, beta, calc, own] = [make(1, 'Alpha'), make(2, 'Beta'), make(3, 'Calculator'), make(4, 'DeskPilot')];

let installed: ApplicationDto[];
let updates: AppUpdateDto[];
let isCounting: boolean;
let failUninstall: string | null;

const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd);
const rows = () => within(screen.getByRole('listbox', { name: 'Apps' })).getAllByRole('option');
const names = () => rows().map((r) => r.querySelector('.app-card-title')!.textContent);
const numbers = (row: HTMLElement) => [...row.querySelectorAll('.app-row-number')].map((n) => n.textContent);
const details = () => screen.getByTestId('application-inspector');

async function open(view = <ApplicationCatalog />) {
  render(view);
  await waitFor(() => expect(calls('get_app_details')).toHaveLength(2));
  await act(async () => {});
}

beforeEach(() => {
  handlers.clear();
  vi.clearAllMocks();
  resetAppUpdatesForTests();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  installed = [alpha, beta, calc, own];
  updates = [];
  isCounting = true;
  failUninstall = null;
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case 'discover_applications':
        return { applications: [...installed], scannedSources: [], partialFailures: [], totalDiscovered: installed.length };
      case 'get_app_details':
        return [
          { applicationId: alpha.id, sizeBytes: 101 * MB, removal: 'uninstaller' },
          { applicationId: beta.id, sizeBytes: a.measure ? 2048 * MB : null, removal: 'uninstaller' },
          { applicationId: calc.id, sizeBytes: null, removal: 'windowsSettings' },
          { applicationId: own.id, sizeBytes: 12 * MB, removal: 'none' },
        ];
      case 'get_screen_time':
        return {
          isEnabled: isCounting,
          apps: isCounting ? [{ applicationId: alpha.id, seconds: [0, 3600, 0, 0, 0, 7200, 48 * 60] }] : [],
        };
      case 'get_app_updates':
        return { updates, checkedAtMs: 1 };
      case 'uninstall_application':
        if (failUninstall) throw { code: 'OPERATION_FAILED', message: failUninstall };
        return a.applicationId === calc.id ? 'windowsSettings' : 'uninstaller';
      case 'get_system_metrics':
        throw { code: 'UNAVAILABLE', message: 'Not here.' };
      case 'get_app_status':
        return { version: '0.14.0', environment: 'test' };
      case 'get_launch_history':
      case 'get_app_preferences':
        return [];
      default:
        return null;
    }
  });
});

afterEach(() => {
  cleanup();
  applyLanguage('en');
  setPipEnabled(true);
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

describe('Size and screen time', () => {
  it('shows both in the list, and a dash for what is not known', async () => {
    await open();
    expect(rows().map(numbers)).toEqual([
      ['101.0 MB', '48m'],
      ['2.0 GB', '–'],
      ['–', '–'],
      ['12.0 MB', '–'],
    ]);
  });

  it('sorts by a column, biggest first, then smallest, then by name again', async () => {
    await open();
    const size = screen.getByRole('button', { name: 'Size' });
    fireEvent.click(size);
    expect(names()).toEqual(['Beta', 'Alpha', 'DeskPilot', 'Calculator']);
    expect(size.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(size);
    expect(names()).toEqual(['DeskPilot', 'Alpha', 'Beta', 'Calculator']);
    fireEvent.click(size);
    expect(names()).toEqual(['Alpha', 'Beta', 'Calculator', 'DeskPilot']);
    fireEvent.click(screen.getByRole('button', { name: 'Screen time' }));
    expect(names()[0]).toBe('Alpha');
  });

  it('keeps the order of equal apps', () => {
    const list = [alpha, beta, calc];
    expect(sortApplications(list, { by: 'size', biggestFirst: true }, () => 1)).toEqual(list);
    expect(sortApplications(list, null, () => 1)).toBe(list);
  });

  it('shows the week of the chosen app, with a word from Pip', async () => {
    await open();
    expect(details().textContent).toContain('101.0 MBOn this PC');
    expect(details().textContent).toContain('48mScreen time today');
    expect(details().textContent).toContain('last 7 days3h 48m');
    const bars = [...details().querySelectorAll<HTMLElement>('.app-week-days i')];
    expect(bars.map((b) => b.style.height)).toEqual(['0%', '50%', '0%', '0%', '0%', '100%', '40%']);
    expect(details().textContent).toContain('Paris to Rome');
    act(() => setPipEnabled(false));
    expect(details().textContent).not.toContain('Pip');
    fireEvent.click(rows()[1]);
    expect(details().textContent).toContain('Nothing counted yet');
  });

  it('hides screen time everywhere while it is switched off', async () => {
    isCounting = false;
    await open();
    expect(numbers(rows()[0])).toEqual(['101.0 MB']);
    expect(screen.queryByText(/Screen time/)).toBeNull();
    expect(details().textContent).toContain('On this PC');
  });

  it('writes times and days in both languages', () => {
    expect([0, 30, 60, 3540, 3600, 7500].map(formatScreenTime)).toEqual(['0m', '<1m', '1m', '59m', '1h 00m', '2h 05m']);
    const saturday = new Date(2027, 0, 2);
    expect(weekDayNames(saturday)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    applyLanguage('fr');
    expect(formatScreenTime(7500)).toBe('2 h 05');
    expect(weekDayNames(saturday)[6]).toMatch(/^sam/);
  });

  it('gives Pip a longer flight for more time', () => {
    const said = [0.5, 3, 9, 20, 60].map((hours) => pipOnScreenTime(hours * 3600));
    expect(new Set(said).size).toBe(5);
  });
});

describe('Uninstall', () => {
  const ask = () => fireEvent.click(within(details()).getByRole('button', { name: /^Uninstall/ }));

  it('asks first, and does nothing when the answer is no', async () => {
    await open();
    ask();
    const dialog = screen.getByRole('dialog', { name: 'Uninstall Alpha?' });
    expect(dialog.textContent).toContain('This frees about 101.0 MB.');
    expect(dialog.textContent).toContain('Alpha’s own uninstaller');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('uninstall_application')).toHaveLength(0);
  });

  it('opens the uninstaller, says so, and updates the list when the app is gone', async () => {
    await open();
    ask();
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Uninstall' })));
    expect(calls('uninstall_application')).toEqual([
      ['uninstall_application', { applicationId: alpha.id, confirmed: true }],
    ]);
    expect(screen.getByText(/Alpha’s uninstaller is open/)).toBeDefined();
    expect((within(details()).getByRole('button', { name: /^Uninstall/ }) as HTMLButtonElement).disabled).toBe(true);

    installed = [beta, calc, own];
    await emit('uninstall-ended', { applicationId: alpha.id, isRemoved: true });
    expect(screen.getByText('Alpha was uninstalled.')).toBeDefined();
    expect(names()).toEqual(['Beta', 'Calculator', 'DeskPilot']);
  });

  it('says when the user closed the uninstaller without using it', async () => {
    await open();
    ask();
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Uninstall' })));
    await emit('uninstall-ended', { applicationId: alpha.id, isRemoved: false });
    expect(screen.getByText('Alpha is still installed.')).toBeDefined();
    expect(screen.queryByText(/uninstaller is open/)).toBeNull();
  });

  it('sends Store apps to the Windows list and looks again when the user is back', async () => {
    await open();
    fireEvent.click(rows()[2]);
    ask();
    const dialog = screen.getByRole('dialog', { name: 'Uninstall Calculator?' });
    expect(dialog.textContent).not.toContain('This frees');
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Open the Windows list' })));
    expect(screen.getByText(/Find Calculator in the Windows list/)).toBeDefined();
    const before = calls('discover_applications').length;
    await act(async () => void fireEvent.focus(window));
    expect(calls('discover_applications')).toHaveLength(before + 1);
    await act(async () => void fireEvent.focus(window));
    expect(calls('discover_applications')).toHaveLength(before + 1);
  });

  it('is not offered for DeskPilot and parts of Windows', async () => {
    await open();
    fireEvent.click(rows()[3]);
    expect(within(details()).queryByRole('button', { name: /^Uninstall/ })).toBeNull();
  });

  it('shows why it did not work', async () => {
    failUninstall = 'Permission was not given, so nothing was uninstalled.';
    await open();
    ask();
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Uninstall' })));
    expect(screen.getByRole('alert').textContent).toBe(failUninstall);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Updates of apps', () => {
  const two: AppUpdateDto[] = [
    { id: 'Contoso.Beta', name: 'Beta 1.0', version: '2.5', applicationId: beta.id },
    { id: 'Microsoft.Runtime', name: 'Some Runtime', version: '9.1', applicationId: null },
  ];

  it('has no chip while there is nothing to update', async () => {
    await open();
    expect(screen.queryByRole('button', { name: /^Updates/ })).toBeNull();
  });

  it('marks the app, filters by updates and lists the ones it cannot place', async () => {
    updates = two;
    await open();
    expect(rows()[1].textContent).toContain('Update');
    expect(rows()[0].textContent).not.toContain('Update');
    const chip = screen.getByRole('button', { name: /^Updates/ });
    expect(chip.textContent).toBe('Updates2');
    fireEvent.click(chip);
    expect(names()).toEqual(['Beta']);
    expect(screen.getByText('Some Runtime')).toBeDefined();
  });

  it('updates only the chosen app, after a click', async () => {
    updates = two;
    await open();
    fireEvent.click(rows()[1]);
    expect(calls('install_apps')).toHaveLength(0);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Update Beta 1.0 to 2.5' })));
    expect(calls('install_apps')).toEqual([['install_apps', { ids: ['Contoso.Beta'], isUpdate: true, confirmed: true }]]);
    expect(screen.getByText('Updating…')).toBeDefined();

    updates = [two[1]];
    await emit('app-updates-changed');
    await emit('install-changed', { isDone: true, failed: [] });
    expect(rows()[1].textContent).not.toContain('Update');
  });

  it('counts them in the sidebar and opens them from a notification', async () => {
    updates = two;
    render(<App />);
    await waitFor(() => expect(document.querySelector('.app-nav-count')?.textContent).toBe('2'));
    await emit('navigate', { view: 'applications', applicationId: null });
    await emit('show-app-updates');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Updates/ }).getAttribute('aria-pressed')).toBe('true')
    );
    expect(names()).toEqual(['Beta']);
  });
});
