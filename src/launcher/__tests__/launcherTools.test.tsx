// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { LauncherApp, buildLauncherGroups, type LauncherTools } from '../LauncherApp';
import { clipDetail, clipQuery, filterClips, groupClipsByDay } from '../clips';
import { matchPcCommands, PC_COMMANDS } from '../pcCommands';
import { parseShortcut } from '../webSearch';
import { applyLanguage } from '../../lib/i18n';
import { FR } from '../../lib/fr';
import type { ApplicationDto, ClipDto, FileResultDto, SettingsDto } from '../../lib/ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const app = (n: number, displayName: string): ApplicationDto => ({
  id: `app_${n.toString(16).padStart(32, '0')}`,
  displayName,
  sources: ['Start Menu (User)'],
  availability: 'Available',
  isInstalled: true,
});
const clip = (id: string, preview: string, more: Partial<ClipDto> = {}): ClipDto => ({
  id,
  kind: 'text',
  preview,
  source: 'Notepad',
  copiedAtMs: Date.now(),
  kept: false,
  width: null,
  height: null,
  ...more,
});
const settings: SettingsDto = {
  theme: 'system',
  historyEnabled: true,
  launcherShortcut: 'Ctrl+Alt+Space',
  launcherShortcutLabel: 'Ctrl+Alt+Space',
  shortcutRegistered: true,
  shortcutMessage: null,
  startWithWindows: false,
  startupStatus: { state: 'disabled' },
  glassEffect: false,
  storeApps: false,
  language: 'en',
  fileSearch: true,
  checkUpdates: true,
  clipboardHistory: true,
  clipboardCount: 2,
  clipboardKept: 0,
  pcCommands: true,
  webSearch: true,
  searchEngine: 'google',
  workspaces: true,
  conversions: true,
  quickTools: true,
  bookmarks: true,
  appInstalls: true,
  filePreviews: true,
  pipOutfit: 'aviator',
  openingAnimation: true,
  askPip: true,
  askPipOnline: false,
  askPipSettings: true,
  screenTime: true,
  updateAlerts: true,
  appUpdateAlerts: true,
  storageAlerts: true,
  storageAlertPercent: 10,
  batteryUse: true,
  batteryAlerts: true,
  checkDownloads: true,
  autoClose: false,
  autoCloseHours: 4,
  keptOpen: [],
  tourDone: true,
};
const allOn: LauncherTools = { clipboardHistory: true, clips: [], pcCommands: true, webSearch: true };

const labels = (query: string, tools: LauncherTools = allOn, apps: ApplicationDto[] = [], files: FileResultDto[] = []) =>
  buildLauncherGroups(query, apps, [], [], [], files, tools).map((g) => g.label);

const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd);
const input = () => screen.getByRole('combobox') as HTMLInputElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const press = (key: string, more: object = {}) =>
  act(async () => {
    fireEvent.keyDown(input(), { key, ...more });
  });

function backend(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (overrides[cmd]) return overrides[cmd]((args ?? {}) as Record<string, unknown>);
    switch (cmd) {
      case 'list_applications':
        return [app(1, 'Slack')];
      case 'get_settings':
        return settings;
      case 'list_clips':
        return [clip('clip_a', 'Meeting moved to Thursday'), clip('clip_b', '#FF8F6B', { kind: 'color' })];
      case 'get_launcher_shortcut':
        return { accelerator: 'Ctrl+Alt+Space', registered: true, message: null };
      default:
        return [];
    }
  });
}

/** Renders the launcher and waits until the settings arrived. */
async function open(overrides?: Parameters<typeof backend>[0]) {
  backend(overrides);
  await act(async () => {
    render(<LauncherApp />);
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  applyLanguage('en');
});

describe('which results the tools add', () => {
  it('adds nothing while the settings are unknown or everything is off', () => {
    const off = { clipboardHistory: undefined, pcCommands: false, webSearch: false };
    for (const query of ['clip', 'restart', 'yt cats', 'pancakes']) {
      expect(labels(query, {})).toEqual([]);
      expect(labels(query, off)).toEqual([]);
    }
  });

  it('"clip" lists copies by day, and still finds an app of that name below', () => {
    const yesterday = Date.now() - 86_400_000;
    const clips = [clip('a', 'one'), clip('b', 'two', { copiedAtMs: yesterday })];
    const tools = { ...allOn, clips };
    expect(labels('clip', tools, [app(1, 'Clipchamp')])).toEqual(['Copied today', 'Copied earlier', 'Apps']);
    expect(labels('clip two', tools)).toEqual(['Copied earlier']);
    expect(labels('clipc', tools, [app(1, 'Clipchamp')])).toEqual(['Apps']);
    // Never offers to search the web for the word itself.
    expect(labels('clip', allOn)).toEqual([]);
  });

  it('while history is off, "clip" offers it below a matching app', () => {
    const off = { ...allOn, clipboardHistory: false };
    expect(labels('clip', off)).toEqual(['Clipboard history']);
    expect(labels('clip', off, [app(1, 'Clipchamp')])).toEqual(['Apps', 'Clipboard history']);
  });

  it('PC commands: listed by "pc", first when named in full, below apps otherwise', () => {
    expect(matchPcCommands('pc').commands).toEqual(PC_COMMANDS);
    expect(matchPcCommands('pc re').commands.map((c) => c.id)).toEqual(['restart', 'empty-bin']);
    expect(matchPcCommands('sh').commands).toEqual([]);
    expect(matchPcCommands('shutdown').commands.map((c) => c.id)).toEqual(['shut-down']);
    const lockApp = [app(1, 'Lock Tool'), app(2, 'Restaurant')];
    expect(labels('lock', allOn, lockApp).slice(0, 2)).toEqual(['PC commands', 'Apps']);
    expect(labels('rest', allOn, lockApp)).toEqual(['Apps', 'PC commands']);
  });

  it('finds PC commands in French too', () => {
    applyLanguage('fr');
    expect(matchPcCommands('éteindre')).toMatchObject({ exact: true, commands: [{ id: 'shut-down' }] });
    expect(matchPcCommands('corbeille').commands.map((c) => c.id)).toEqual(['empty-bin']);
    expect(matchPcCommands('lock').commands.map((c) => c.id)).toEqual(['lock']);
  });

  it('offers the web only when nothing on the PC matches and files were searched', () => {
    const file: FileResultDto = { id: 'f', name: 'pancakes.txt', folder: 'Documents', isFolder: false, canOpen: true };
    expect(labels('pancakes')).toEqual(['Search the web']);
    expect(labels('pancakes', { ...allOn, filesPending: true })).toEqual([]);
    expect(labels('pancakes', allOn, [], [file])).toEqual(['Files and folders']);
    expect(labels('slack', allOn, [app(1, 'Slack')])).toEqual(['Apps']);
  });

  it('site shortcuts need a space, and an app of that name comes first', () => {
    expect(parseShortcut('yt cats')).toMatchObject({ site: { id: 'youtube' }, words: 'cats' });
    expect(parseShortcut('YT ')).toMatchObject({ words: '' });
    expect(parseShortcut('yt')).toBeNull();
    expect(parseShortcut('ytcats')).toBeNull();
    expect(labels('yt cats')).toEqual(['YouTube', 'Other shortcuts']);
    expect(labels('yt ')).toEqual(['Other shortcuts']);
    expect(labels('g hub', allOn, [app(1, 'G HUB')])).toEqual(['Apps', 'Google', 'Other shortcuts']);
  });
});

describe('describing copies', () => {
  it('says where and when, or what it is', () => {
    const now = Date.now();
    const at = now - 2 * 60_000;
    expect(clipDetail(clip('a', 'x', { copiedAtMs: at }), now)).toBe('Copied from Notepad, 2 min ago');
    expect(clipDetail(clip('a', 'x', { copiedAtMs: at, source: null, kind: 'link', kept: true }), now)).toBe('Kept · Link, 2 min ago');
    applyLanguage('fr');
    expect(clipDetail(clip('a', 'x', { copiedAtMs: at }), now)).toBe('Copié depuis Notepad, il y a 2 min');
  });

  it('filters by text, app, kind and "kept", without accents', () => {
    const clips = [
      clip('a', 'Réunion jeudi'),
      clip('b', '', { kind: 'picture', width: 10, height: 20, source: 'Snipping Tool' }),
      clip('c', 'address', { kept: true }),
    ];
    const ids = (words: string) => filterClips(clips, words).map((c) => c.id);
    expect(ids('')).toEqual(['a', 'b', 'c']);
    expect(ids('reunion')).toEqual(['a']);
    expect(ids('picture')).toEqual(['b']);
    expect(ids('snip')).toEqual(['b']);
    expect(ids('kept')).toEqual(['c']);
    expect(ids('note jeudi')).toEqual(['a']);
  });

  it('splits by calendar day', () => {
    const now = new Date(2026, 5, 10, 0, 30);
    const clips = [clip('a', 'x', { copiedAtMs: now.getTime() - 60_000 }), clip('b', 'y', { copiedAtMs: now.getTime() - 3_600_000 })];
    const { today, earlier } = groupClipsByDay(clips, now);
    expect([today.map((c) => c.id), earlier.map((c) => c.id)]).toEqual([['a'], ['b']]);
  });

  it('recognises its words only', () => {
    expect(clipQuery('clip')).toBe('');
    expect(clipQuery('Clipboard  main street')).toBe('main street');
    expect(clipQuery('presse-papiers')).toBe('');
    expect(clipQuery('clipping')).toBeNull();
  });
});

describe('clipboard history in the launcher', () => {
  it('Enter pastes the selected copy by its ID', async () => {
    await open();
    type('clip');
    expect(screen.getByText('Meeting moved to Thursday')).toBeDefined();
    await press('ArrowDown');
    await press('Enter');
    expect(calls('paste_clip')).toEqual([['paste_clip', { clipId: 'clip_b' }]]);
  });

  it('Ctrl+P keeps and Delete removes, but Delete still edits the text', async () => {
    await open({
      set_clip_kept: () => [clip('clip_a', 'Meeting moved to Thursday', { kept: true })],
      remove_clip: () => [],
    });
    type('clip');
    await press('p', { ctrlKey: true });
    expect(calls('set_clip_kept')[0][1]).toEqual({ clipId: 'clip_a', kept: true });
    expect(screen.getByText(/^Kept ·/)).toBeDefined();

    input().setSelectionRange(0, 0);
    await press('Delete');
    expect(calls('remove_clip')).toHaveLength(0);
    input().setSelectionRange(4, 4);
    await press('Delete');
    expect(calls('remove_clip')[0][1]).toEqual({ clipId: 'clip_a' });
    expect(screen.getByText(/Nothing copied yet/)).toBeDefined();
  });

  it('asks before remembering anything, and Not now changes nothing', async () => {
    const off = { ...settings, clipboardHistory: false, clipboardCount: 0 };
    await open({ get_settings: () => off, list_clips: () => [], set_clipboard_history: () => ({ ...off, clipboardHistory: true }) });
    type('clip');
    expect(await screen.findByRole('group', { name: 'Remember what you copy?' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(input().value).toBe('');
    expect(calls('set_clipboard_history')).toHaveLength(0);

    type('clip');
    await screen.findByRole('group', { name: 'Remember what you copy?' });
    await press('Enter');
    expect(calls('set_clipboard_history')).toEqual([['set_clipboard_history', { enabled: true }]]);
    expect(screen.getByText(/Nothing copied yet/)).toBeDefined();
  });

  it('Enter on "clip" opens a matching app instead of turning history on', async () => {
    await open({
      get_settings: () => ({ ...settings, clipboardHistory: false }),
      list_applications: () => [app(7, 'Clipchamp')],
    });
    type('clip');
    await press('Enter');
    expect(calls('launch_application')).toHaveLength(1);
    expect(calls('set_clipboard_history')).toHaveLength(0);
  });
});

describe('PC commands in the launcher', () => {
  it('runs a harmless command at once', async () => {
    await open();
    type('lock');
    await press('Enter');
    expect(calls('run_pc_command')).toEqual([['run_pc_command', { commandId: 'lock', confirmed: false }]]);
  });

  it('asks before shutting down, with Cancel ready', async () => {
    await open();
    type('shut down');
    await press('Enter');
    const question = screen.getByRole('alertdialog', { name: 'Shut down this PC?' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    // Enter typed in the search field by accident does nothing while the question is open.
    await press('Enter');
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls('run_pc_command')).toHaveLength(0);
    expect(document.activeElement).toBe(input());

    await press('Enter');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await press('Enter');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Tab' });
    const confirm = screen.getByRole('button', { name: 'Shut down' });
    expect(document.activeElement).toBe(confirm);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(calls('run_pc_command')).toEqual([['run_pc_command', { commandId: 'shut-down', confirmed: true }]]);
    expect(question.isConnected).toBe(false);
  });

  it('explains a command that failed', async () => {
    await open({
      run_pc_command: () => {
        throw { code: 'NOT_FOUND', message: 'The recycle bin is already empty.' };
      },
    });
    type('empty recycle bin');
    await press('Enter');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Empty recycle bin' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('already empty');
    expect(calls('hide_launcher')).toHaveLength(0);
  });
});

describe('web search in the launcher', () => {
  it('sends only the site and the words, on Enter', async () => {
    await open();
    type('how to make pancakes');
    expect(await screen.findByText('Search for “how to make pancakes”')).toBeDefined();
    expect(calls('search_web')).toHaveLength(0);
    await press('Enter');
    expect(calls('search_web')).toEqual([['search_web', { site: 'web', words: 'how to make pancakes' }]]);
  });

  it('remembers an Enter pressed before the file search answered', async () => {
    await open();
    type('pancakes');
    await press('Enter');
    expect(calls('search_web')).toHaveLength(0);
    await vi.waitFor(() => expect(calls('search_web')).toHaveLength(1));
  });

  it('shows a chip for a site shortcut, which Backspace removes', async () => {
    await open();
    type('yt ');
    expect(input().value).toBe('');
    type('cats');
    expect(input().value).toBe('cats');
    expect(screen.getByText('Search YouTube for “cats”')).toBeDefined();

    // Another shortcut takes the words along.
    fireEvent.click(screen.getByText('Wikipedia'));
    expect(screen.getByText('Search Wikipedia for “cats”')).toBeDefined();
    await press('Enter');
    expect(calls('search_web')).toEqual([['search_web', { site: 'wikipedia', words: 'cats' }]]);

    type('gh ');
    expect(input().value).toBe('');
    await press('Backspace');
    expect(input().value).toBe('gh');
  });
});

describe('texts', () => {
  it('questions are translated', () => {
    for (const { confirm } of PC_COMMANDS) {
      if (confirm) expect([confirm.title in FR, confirm.detail in FR]).toEqual([true, true]);
    }
  });
});
