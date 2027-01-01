// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import * as tauriEvent from '@tauri-apps/api/event';
import { LauncherApp, buildLauncherGroups, MAX_APP_RESULTS, LAUNCHER_ACTIONS } from '../LauncherApp';
import { isTauriRuntime, onTauriEvent, NAVIGATE_EVENT } from '../../lib/tauriEnv';
import App from '../../App';
import type { ApplicationDto, AppPreferenceDto, FileResultDto, LaunchHistoryEntryDto, OpenWindowDto } from '../../lib/ipc';
import { matchSettingsPages } from '../settingsPages';
import { applyLanguage } from '../../lib/i18n';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// Captures listeners so tests can fire Tauri events.
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return () => listeners.delete(event);
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onFocusChanged: vi.fn(async () => () => {}) }),
}));

const id = (n: number) => `app_${n.toString(16).padStart(32, '0')}`;
const app = (n: number, name: string, availability: ApplicationDto['availability'] = 'Available'): ApplicationDto => ({
  id: id(n),
  displayName: name,
  publisher: 'Contoso',
  version: '1.0',
  sources: ['Start Menu (User)'],
  availability,
  isInstalled: true,
});

const apps = [
  app(1, 'Windows Terminal'),
  app(2, 'Windows Terminal Preview'),
  app(3, 'Slack', 'Unverified'),
  app(4, 'Legacy CAD', 'MissingTarget'),
  app(5, 'Visual Studio Code'),
];
const history: LaunchHistoryEntryDto[] = [
  { applicationId: id(5), displayName: 'Visual Studio Code', launchedAtMs: 2, launchCount: 1 },
  { applicationId: id(4), displayName: 'Legacy CAD', launchedAtMs: 1, launchCount: 1 },
];

const pref = (n: number, choice: Partial<AppPreferenceDto>): AppPreferenceDto => ({
  applicationId: id(n),
  displayName: `App ${n}`,
  pinned: false,
  hidden: false,
  alias: null,
  ...choice,
});

const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd);

function backend(overrides: Record<string, (args?: unknown) => unknown> = {}) {
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (overrides[cmd]) return overrides[cmd](args);
    switch (cmd) {
      case 'list_applications':
        return apps;
      case 'get_launch_history':
        return history;
      case 'get_launcher_shortcut':
        return { accelerator: 'Ctrl+Alt+Space', registered: true, message: null };
      case 'get_system_metrics':
        return {
          cpu: { brandName: 'Test CPU', logicalCores: 8, architecture: 'x86_64', utilizationPercent: 10 },
          memory: { totalBytes: 16e9, availableBytes: 8e9, usedBytes: 8e9, usedPercent: 50 },
          storage: { drives: [] },
          system: { uptimeSeconds: 60, appUptimeSeconds: 5, osName: 'Windows 11', architecture: 'x86_64' },
          sampledAtMs: 0,
        };
      default:
        return undefined;
    }
  });
}

const input = () => screen.getByRole('combobox', { name: /search apps/i });
const options = () => screen.getAllByRole('option');

describe('buildLauncherGroups', () => {
  it('with no query shows installed recent apps, then actions', () => {
    const groups = buildLauncherGroups('', apps, history);
    expect(groups.map((g) => g.label)).toEqual(['Recent', 'DeskPilot']);
    // Legacy CAD is missing, so it is left out of Recent.
    expect(groups[0].items).toHaveLength(1);
    expect(groups[1].items).toHaveLength(LAUNCHER_ACTIONS.length);
  });

  it('with a query ranks matching apps first and excludes missing ones', () => {
    const groups = buildLauncherGroups('term', apps, history);
    expect(groups[0].label).toBe('Apps');
    const names = groups[0].items.map((i) => (i.kind === 'app' ? i.app.displayName : ''));
    expect(names).toEqual(['Windows Terminal', 'Windows Terminal Preview']);
    expect(buildLauncherGroups('legacy', apps, history)).toEqual([]);
  });

  it('matches actions by their words and caps app results', () => {
    expect(buildLauncherGroups('proc', apps, []).flatMap((g) => g.items)).toEqual([
      { kind: 'action', action: LAUNCHER_ACTIONS.find((a) => a.id === 'processes') },
    ]);
    const many = Array.from({ length: 20 }, (_, i) => app(100 + i, `Tool ${i}`));
    expect(buildLauncherGroups('tool', many, [])[0].items).toHaveLength(MAX_APP_RESULTS);
  });
});

describe('buildLauncherGroups with preferences and sums', () => {
  const names = (groups: ReturnType<typeof buildLauncherGroups>, label: string) =>
    groups.find((g) => g.label === label)?.items.map((i) => (i.kind === 'app' ? i.app.displayName : ''));

  it('lists pins first, without repeating them, and leaves out hidden and unopenable apps', () => {
    const prefs = [pref(5, { pinned: true }), pref(4, { pinned: true }), pref(99, { pinned: true }), pref(2, { hidden: true })];
    const recent = [2, 5, 1].map((n) => ({ applicationId: id(n), displayName: '', launchedAtMs: n, launchCount: 1 }));
    const groups = buildLauncherGroups('', apps, recent, prefs);
    expect(names(groups, 'Pinned')).toEqual(['Visual Studio Code']);
    expect(names(groups, 'Recent')).toEqual(['Windows Terminal']);
    expect(names(buildLauncherGroups('term', apps, [], prefs), 'Apps')).toEqual(['Windows Terminal']);
    expect(buildLauncherGroups('slack', apps, [])).toEqual([]);
  });

  it('ranks equal matches by how often they were opened', () => {
    const used = [{ applicationId: id(2), displayName: '', launchedAtMs: 1, launchCount: 9 }];
    expect(names(buildLauncherGroups('term', apps, used), 'Apps')?.[0]).toBe('Windows Terminal Preview');
  });

  it('puts the result of a sum first', () => {
    expect(buildLauncherGroups('2+2', apps, [])[0]).toEqual({
      label: 'Calculator',
      items: [{ kind: 'calculation', expression: '2+2', result: '4' }],
    });
  });
});

describe('tauriEnv outside Tauri', () => {
  it('is a no-op without the Tauri runtime', () => {
    expect(isTauriRuntime()).toBe(false);
    const off = onTauriEvent('x', () => {});
    expect(tauriEvent.listen).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
  });
});

describe('LauncherApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
  });
  afterEach(() => cleanup());

  it('loads the cached catalog, and scans once only when it is empty', async () => {
    backend({
      list_applications: () => [],
      discover_applications: () => ({ applications: apps, scannedSources: [], partialFailures: [], totalDiscovered: apps.length }),
    });
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    expect(calls('list_applications')).toHaveLength(1);
    expect(calls('discover_applications')).toHaveLength(1);
  });

  it('does not rescan when the catalog is already loaded', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    expect(calls('discover_applications')).toHaveLength(0);
    expect(document.activeElement).toBe(input());
  });

  it('Enter opens the selected verified app and hides the launcher', async () => {
    backend({ launch_application: () => ({ applicationId: id(1), processId: 7 }) });
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');

    fireEvent.change(input(), { target: { value: 'term' } });
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });

    expect(calls('launch_application')[0][1]).toEqual({ applicationId: id(1) });
    expect(calls('hide_launcher')).toHaveLength(1);
  });

  it('arrow keys move the selection and update aria-activedescendant', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'term' } });

    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe('launcher-item-1');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(options()[0].getAttribute('aria-selected')).toBe('true'); // wraps around
  });

  it('Enter copies the result of a sum and closes', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: '12 * 8' } });
    expect(options()[0].textContent).toContain('96');

    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(writeText).toHaveBeenCalledWith('96');
    expect(calls('hide_launcher')).toHaveLength(1);

    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.change(input(), { target: { value: '1+1' } });
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(screen.getByRole('alert').textContent).toContain('The answer is 2.');
    vi.unstubAllGlobals();
  });

  it('uses the saved pins and aliases', async () => {
    backend({ get_app_preferences: () => [pref(1, { pinned: true }), pref(5, { alias: 'edit' })] });
    render(<LauncherApp />);
    await screen.findByText('Pinned');
    expect(options()[0].textContent).toContain('Windows Terminal');
    fireEvent.change(input(), { target: { value: 'edit' } });
    expect(options()[0].textContent).toContain('Visual Studio Code');
  });

  it('Ctrl+Enter shows the app in DeskPilot instead of opening it', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'visual' } });

    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true });
    });
    expect(calls('show_main_window')[0][1]).toEqual({ view: 'applications', applicationId: id(5) });
    expect(calls('launch_application')).toHaveLength(0);
  });

  it('actions open the matching DeskPilot view', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'system' } });

    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(calls('show_main_window')[0][1]).toEqual({ view: 'system', applicationId: null });
  });

  it('a failed launch keeps the launcher open with an explanation', async () => {
    backend({
      launch_application: () => {
        throw { code: 'PERMISSION_DENIED', message: 'Access to execute target binary was denied by the operating system.' };
      },
    });
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'visual' } });

    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Windows or DeskPilot blocked this launch');
    expect(alert.textContent).toContain('Ctrl+Enter');
    expect(calls('hide_launcher')).toHaveLength(0);
  });

  it('Esc clears the query first, then hides the launcher', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'term' } });

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect((input() as HTMLInputElement).value).toBe('');
    expect(calls('hide_launcher')).toHaveLength(0);

    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(calls('hide_launcher')).toHaveLength(1);
  });

  it('explains a shortcut conflict in the footer', async () => {
    backend({
      get_launcher_shortcut: () => ({
        accelerator: 'Ctrl+Alt+Space',
        registered: false,
        message: 'Ctrl+Alt+Space is already used by another app.',
      }),
    });
    render(<LauncherApp />);
    expect(await screen.findByText(/already used by another app/)).toBeDefined();
  });

  it('shows an empty-results message', async () => {
    backend();
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    fireEvent.change(input(), { target: { value: 'zzzz' } });
    expect(screen.getByText(/Nothing matches/)).toBeDefined();
  });
});

describe('Main window navigation from the launcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });
  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('switches to Apps with the requested app selected, and shows the shortcut', async () => {
    backend({
      get_app_status: () => ({ appName: 'DeskPilot', version: '0.1.1', status: 'ready', uptimeSeconds: 1, environment: 'development' }),
      discover_applications: () => ({ applications: apps, scannedSources: [], partialFailures: [], totalDiscovered: apps.length }),
      get_launch_history: () => [],
    });
    render(<App />);
    expect(await screen.findByText('opens the quick launcher from anywhere')).toBeDefined();
    await waitFor(() => expect(listeners.has(NAVIGATE_EVENT)).toBe(true));

    await act(async () => {
      listeners.get(NAVIGATE_EVENT)!({ payload: { view: 'applications', applicationId: id(3) } });
    });

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /^apps$/i })).toBeDefined();
      expect(screen.getByTestId('application-inspector').textContent).toContain('Slack');
    });
  });

  it('ignores an unknown view', async () => {
    backend({
      get_app_status: () => ({ appName: 'DeskPilot', version: '0.1.1', status: 'ready', uptimeSeconds: 1, environment: 'development' }),
      get_launch_history: () => [],
    });
    render(<App />);
    await waitFor(() => expect(listeners.has(NAVIGATE_EVENT)).toBe(true));
    await act(async () => {
      listeners.get(NAVIGATE_EVENT)!({ payload: { view: 'plugins', applicationId: null } });
    });
    expect(screen.getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('files, windows and Windows settings', () => {
  const pdf: FileResultDto = { id: `file_${'a'.repeat(32)}`, name: 'Invoice.pdf', folder: 'Documents › 2026', isFolder: false, canOpen: true };
  const setup: FileResultDto = { ...pdf, id: `file_${'b'.repeat(32)}`, name: 'invoice-setup.exe', canOpen: false };
  const open: OpenWindowDto = { id: 'win_1a_2b', title: 'Invoice draft - Word', appName: 'Word', applicationId: null, onTop: false };

  beforeEach(() => vi.mocked(tauriCore.invoke).mockReset());
  afterEach(cleanup);

  const type = (value: string) => fireEvent.change(input(), { target: { value } });
  const enter = (mods = {}) => fireEvent.keyDown(input(), { key: 'Enter', ...mods });

  it('lists files last, so results above them never move', () => {
    const labels = buildLauncherGroups('vis', apps, [], [], [{ ...open, title: 'vis' }], [pdf]).map((g) => g.label);
    expect(labels).toEqual(['Apps', 'Open windows', 'Files and folders']);
  });

  it('puts apps that only share scattered letters below real matches, but above files', () => {
    const reset = { ...apps[0], id: 'reset', displayName: 'Reset the Visual Studio 2022 Experimental Instance', publisher: undefined };
    const groups = (query: string, preferences: AppPreferenceDto[] = []) =>
      buildLauncherGroups(query, [reset], [], preferences, [{ ...open, title: 'Reseau' }], [pdf]).map((g) => g.label);
    applyLanguage('fr');
    try {
      expect(groups('reseau')).toEqual(['Fenêtres ouvertes', 'Paramètres Windows', 'Applications', 'Fichiers et dossiers']);
      expect(groups('reset')[0]).toBe('Applications');
      // The user's own alias is never a guess.
      expect(groups('reseau', [{ applicationId: 'reset', pinned: false, hidden: false, alias: 'réseau', displayName: reset.displayName }])[0]).toBe('Applications');
    } finally {
      applyLanguage('en');
    }
  });

  it('finds settings pages by label or keyword, label first', () => {
    expect(matchSettingsPages('blue').map((p) => p.id)).toEqual(['bluetooth', 'night-light']);
    expect(matchSettingsPages('wallpaper').map((p) => p.id)).toEqual(['background']);
    expect(matchSettingsPages('wi-fi').map((p) => p.id)).toEqual(['wifi']);
    expect(matchSettingsPages('b')).toEqual([]);
    expect(matchSettingsPages('')).toEqual([]);
  });

  it('opens a file with Enter and shows it in its folder with Ctrl+Enter, by ID only', async () => {
    backend({ search_files: () => [pdf] });
    render(<LauncherApp />);
    type('invoice');
    await screen.findByText('Invoice.pdf');
    enter({ ctrlKey: true });
    await waitFor(() => expect(calls('show_file_in_folder')).toEqual([['show_file_in_folder', { fileId: pdf.id }]]));
    expect(calls('open_file')).toEqual([]);

    await waitFor(() => expect(calls('hide_launcher')).toHaveLength(1));
    type('invoice');
    await screen.findByText('Invoice.pdf');
    enter();
    await waitFor(() => expect(calls('open_file')).toEqual([['open_file', { fileId: pdf.id }]]));
  });

  it('never opens a program from file results, only its folder', async () => {
    backend({ search_files: () => [setup] });
    render(<LauncherApp />);
    type('invoice');
    await screen.findByText('invoice-setup.exe');
    enter();
    await waitFor(() => expect(calls('show_file_in_folder')).toHaveLength(1));
    expect(calls('open_file')).toEqual([]);
  });

  it('does not show files that belong to an earlier query', async () => {
    backend({ search_files: (a) => ((a as { query: string }).query === 'invoice' ? [pdf] : new Promise(() => {})) });
    render(<LauncherApp />);
    type('invoice');
    await screen.findByText('Invoice.pdf');
    type('invoices');
    expect(screen.queryByText('Invoice.pdf')).toBeNull();
  });

  it('switches to an open window and explains when it is gone', async () => {
    backend({
      list_open_windows: () => [open],
      switch_to_window: () => Promise.reject({ code: 'NOT_FOUND', message: 'This window has been closed.' }),
    });
    render(<LauncherApp />);
    type('draft');
    await screen.findByText('Invoice draft - Word');
    enter();
    expect((await screen.findByRole('alert')).textContent).toContain('This window has been closed.');
    expect(calls('switch_to_window')).toEqual([['switch_to_window', { windowId: 'win_1a_2b' }]]);
    expect(calls('hide_launcher')).toEqual([]);
  });

  it('opens a Windows settings page by ID', async () => {
    backend();
    render(<LauncherApp />);
    type('bluetooth');
    enter();
    await waitFor(() => expect(calls('open_windows_setting')).toEqual([['open_windows_setting', { pageId: 'bluetooth' }]]));
  });

  it('runs an app as administrator with Ctrl+Shift+Enter, but not a Store app', async () => {
    const store = { ...app(9, 'Photos'), sources: ['Packaged apps'] };
    backend({ list_applications: () => [app(5, 'Visual Studio Code'), store] });
    render(<LauncherApp />);
    await screen.findByText('Visual Studio Code');
    type('photos');
    enter({ ctrlKey: true, shiftKey: true });
    expect((await screen.findByRole('alert')).textContent).toContain("Store apps can't be started as administrator");
    type('visual');
    enter({ ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(calls('run_application_as_admin')).toEqual([['run_application_as_admin', { applicationId: id(5) }]]));
    expect(calls('launch_application')).toEqual([]);
  });
});

describe('mouse at rest over the launcher', () => {
  it('keeps the first result selected until the mouse really moves', async () => {
    backend();
    render(<LauncherApp />);
    await waitFor(() => expect(options().length).toBeGreaterThan(2));
    const selected = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true');
    const last = options().length - 1;
    fireEvent.mouseMove(options()[last], { screenX: 50, screenY: 400 });
    fireEvent.mouseMove(options()[last], { screenX: 50, screenY: 400 });
    expect(selected()).toBe(0);
    fireEvent.mouseMove(options()[last], { screenX: 51, screenY: 400 });
    expect(selected()).toBe(last);
  });
});
