// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { buildLauncherGroups, LauncherApp, moveSelection, type LauncherGroup, type LauncherTools } from '../LauncherApp';
import { clockText, FocusWindow } from '../FocusWindow';
import { TimerWindow } from '../TimerWindow';
import { noteTime } from '../quickItems';
import { applyLanguage } from '../../lib/i18n';
import type { ApplicationDto, FileResultDto, LauncherItemsDto, OpenWindowDto, SettingsDto, TimerDto } from '../../lib/ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const app = (n: number, displayName: string, sources = ['Start Menu (User)']): ApplicationDto => ({
  id: `app_${n.toString(16).padStart(32, '0')}`,
  displayName,
  sources,
  availability: 'Available',
  isInstalled: true,
});
const settings = {
  language: 'en',
  theme: 'light',
  clipboardHistory: false,
  clipboardCount: 0,
  pcCommands: true,
  webSearch: true,
  workspaces: true,
  conversions: true,
  quickTools: true,
} as SettingsDto;
const slack = app(1, 'Slack');
const saved: LauncherItemsDto = {
  snippets: [
    { id: 'text_1', word: 'mail', name: 'My email address', text: 'hello@example.com' },
    { id: 'text_2', word: 'thanks', name: 'Mail reply: thank you', text: 'Hi,\nthank you.' },
  ],
  workspaces: [
    {
      id: 'work_1',
      word: 'work',
      name: 'Office',
      items: [
        { kind: 'app', id: slack.id, name: 'Slack' },
        { kind: 'folder', id: 'fold_1', name: 'Projects' },
      ],
    },
  ],
  notes: [{ id: 'note_1', text: 'Printer code is on the shelf', createdAtMs: 1000 }],
  sites: [
    { id: 'site_1', word: 'amazon', name: 'Amazon', url: 'https://www.amazon.com/s?k={words}' },
    { id: 'site_2', word: 'bank', name: 'My bank', url: 'https://bank.example/' },
  ],
  reminders: [{ id: 'remind_1', text: 'pay the bill', dueAtMs: 4_000_000_000_000, repeat: 'never' }],
};
const chrome: OpenWindowDto = { id: '7:42', title: 'Flight prices', appName: 'Chrome', applicationId: null, onTop: false };
const timer: TimerDto = { id: 'timer_1', kind: 'timer', pausedMs: null, label: 'tea', seconds: 600, endsAtMs: Date.now() + 65_000, rung: false };
const invoice: FileResultDto = { id: 'file_1', name: 'invoice.pdf', folder: 'Documents', isFolder: false, canOpen: true };

const all: LauncherTools = {
  ...saved,
  conversions: true,
  quickTools: true,
  previousWindow: chrome,
  timers: [timer],
  levels: { volume: 30, brightness: null },
  facts: {
    battery: { percent: 82, pluggedIn: false, minutesLeft: 241 },
    drives: [{ drive: 'C:', availableBytes: 118 * 1024 ** 3, totalBytes: 512 * 1024 ** 3 }],
    networkAddress: '192.168.1.24',
  },
};
const groups = (query: string, tools: LauncherTools = all, apps: ApplicationDto[] = []) =>
  buildLauncherGroups(query, apps, [], [], [], [], tools);
const labels = (...args: Parameters<typeof groups>) => groups(...args).map((g) => g.label);

const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd).map(([, args]) => args);
const input = () => screen.getByRole('combobox') as HTMLInputElement;
const type = (value: string) =>
  act(async () => {
    fireEvent.change(input(), { target: { value } });
  });
const press = (key: string, more: object = {}) =>
  act(async () => {
    fireEvent.keyDown(input(), { key, ...more });
  });
const selected = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent;

async function open(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (overrides[cmd]) return overrides[cmd]((args ?? {}) as Record<string, unknown>);
    switch (cmd) {
      case 'list_applications':
        return [slack, app(2, 'Calculator', ['Packaged apps'])];
      case 'get_settings':
        return settings;
      case 'get_launcher_items':
        return saved;
      case 'get_previous_window':
        return chrome;
      case 'get_levels':
        return all.levels;
      case 'list_timers':
        return [timer];
      default:
        return [];
    }
  });
  await act(async () => {
    render(<LauncherApp />);
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  applyLanguage('en');
});

describe('which words show the tools', () => {
  it('shows nothing when the tools are off', () => {
    for (const query of [':happy', 'left', 'timer 5', 'note x', 'qr', 'volume 40', 'free space', 'password 20', 'today + 1 day', '1 km in m', 'work']) {
      expect(labels(query, {}), query).toEqual([]);
    }
  });

  it('the words of the user come first, others that start like it below apps', () => {
    expect(labels('work', all, [app(3, 'Workflow')])).toEqual(['Workspaces', 'Apps']);
    expect(labels('mail', all, [app(3, 'Mail')])).toEqual(['Saved text', 'Apps']);
    expect(groups('mail')[0].items).toHaveLength(2);
    expect(labels('thank', all, [app(3, 'Thankful')])).toEqual(['Apps', 'Saved text']);
    expect(labels('offi', all, [app(3, 'Backoffice')])).toEqual(['Workspaces', 'Apps']);
  });

  it('a word alone never hides an app that starts with it', () => {
    for (const [query, label] of [['note', 'Your notes'], ['volume', 'Controls'], ['timer', 'Timer'], ['left', 'Move “Flight prices”'], ['qr', 'Link to phone']]) {
      const name = `${query.charAt(0).toUpperCase()}${query.slice(1)} Pro`;
      expect(labels(query, all, [app(3, name)])[0], query).toBe('Apps');
      expect(labels(query)[0], query).toBe(label);
    }
    expect(labels('ip', all, [app(3, 'Snipping Tool')]).slice(0, 2)).toEqual(['This PC', 'Apps']);
    expect(labels('note buy milk', all, [app(3, 'Note buy milk')])[0]).toBe('Notes');
  });

  it('answers about this PC, with the asked one first', () => {
    const names = (query: string) =>
      groups(query).flatMap((g) => g.items.map((i) => (i.kind === 'answer' ? [i.answer.name] : [])).flat());
    expect(names('battery')).toEqual(['82%, about 4 h left', '118 GB free on C:', '192.168.1.24']);
    expect(names('ip')[0]).toBe('192.168.1.24');
    expect(names('today + 1 day')).toHaveLength(1);
  });

  it('offers no places without a window to move', () => {
    expect(labels('left', { ...all, previousWindow: null })).toEqual([]);
  });

  it('says when a note was written', () => {
    const now = new Date(2026, 11, 30, 15, 0).getTime();
    expect(noteTime(new Date(2026, 11, 30, 0, 1).getTime(), now)).toMatch(/^Today, /);
    expect(noteTime(new Date(2026, 11, 29, 23, 59).getTime(), now)).toBe('Yesterday');
    expect(noteTime(new Date(2026, 11, 28, 23, 59).getTime(), now)).toBe('Monday');
    expect(noteTime(new Date(2026, 10, 2).getTime(), now)).toMatch(/2026/);
  });
});

describe('moving the selection', () => {
  const group = (count: number, columns?: number): LauncherGroup => ({ label: `${count}`, columns, items: Array(count).fill(null) });
  it('goes row by row in a grid and into the groups around it', () => {
    const list = [group(1), group(9, 4), group(2)];
    const down = (i: number) => moveSelection(list, i, 'down');
    const up = (i: number) => moveSelection(list, i, 'up');
    expect([down(0), down(1), down(4), down(5), down(6), down(9), down(11)]).toEqual([1, 5, 8, 9, 9, 10, 0]);
    expect([up(0), up(1), up(4), up(5), up(9), up(10)]).toEqual([11, 0, 0, 1, 5, 9]);
    expect(moveSelection([], 0, 'down')).toBe(0);
  });
});

describe('actions menu', () => {
  it('Tab lists what can be done, and Enter does it', async () => {
    await open();
    await type('slack');
    await press('Tab');
    const menu = screen.getByRole('listbox', { name: 'Actions for Slack' });
    expect(within(menu).getAllByRole('option').map((o) => o.querySelector('span')?.textContent)).toEqual([
      'Open', 'Run as administrator', 'Show in its folder', 'Copy its path', 'Show in DeskPilot', 'Pin to Home', 'Hide from search',
    ]);
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Enter');
    expect(calls('show_app_in_folder')).toEqual([{ applicationId: slack.id }]);
    expect(calls('launch_application')).toEqual([]);
  });

  it('Escape only closes the menu, and Store apps have no file actions', async () => {
    await open();
    await type('calculator');
    await press('Tab');
    expect(screen.queryByText('Copy its path')).toBeNull();
    await press('Escape');
    expect(screen.queryByText('Pin to Home')).toBeNull();
    expect(input().value).toBe('calculator');
    expect(calls('hide_launcher')).toEqual([]);
  });

  it('says when an app was hidden', async () => {
    await open({ set_app_hidden: () => [{ applicationId: slack.id, pinned: false, hidden: true, alias: null }] });
    await type('slack');
    await press('Tab');
    fireEvent.click(screen.getByText('Hide from search'));
    expect(await screen.findByText('Slack is hidden.')).toBeDefined();
    expect(calls('set_app_hidden')).toEqual([{ applicationId: slack.id, hidden: true }]);
    expect(screen.queryByRole('option', { name: /Slack/ })).toBeNull();
  });

  it('copies a file', async () => {
    await open({ search_files: () => [invoice] });
    await type('invoice');
    await screen.findByText('invoice.pdf');
    await press('Tab');
    await press('ArrowUp');
    await press('ArrowUp');
    await press('Enter');
    expect(calls('copy_file')).toEqual([{ fileId: 'file_1' }]);
  });
});

describe('workspaces', () => {
  it('opens each part in order, says what was open, and closes', async () => {
    vi.useFakeTimers();
    await open({ open_workspace_item: ({ index }) => index === 0 });
    await type('work');
    await press('Enter');
    expect(screen.getByText('Office is taking off')).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByText('✓ Already open')).toBeDefined();
    expect(screen.getByText('✓ Now open')).toBeDefined();
    expect(calls('open_workspace_item')).toEqual([{ id: 'work_1', index: 0 }, { id: 'work_1', index: 1 }]);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(calls('hide_launcher')).toHaveLength(1);
  });

  it('Escape leaves out the rest', async () => {
    vi.useFakeTimers();
    await open({ open_workspace_item: () => false });
    await type('work');
    await press('Enter');
    await act(() => vi.advanceTimersByTimeAsync(50));
    await press('Escape');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(calls('open_workspace_item')).toHaveLength(1);
  });

  it('stays open to show what failed', async () => {
    vi.useFakeTimers();
    await open({
      open_workspace_item: ({ index }) => {
        if (index === 1) throw { code: 'NOT_FOUND', message: 'This folder is no longer there.' };
        return false;
      },
    });
    await type('work');
    await press('Enter');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText('Some things didn’t open')).toBeDefined();
    expect(screen.getByText('This folder is no longer there.')).toBeDefined();
    expect(calls('hide_launcher')).toEqual([]);
  });
});

describe('quick tools in the launcher', () => {
  it('moves the window to the place chosen with the arrow keys', async () => {
    await open();
    await type('left');
    expect(selected()).toBe('Left half');
    await press('ArrowRight');
    await press('ArrowDown');
    await press('Enter');
    expect(calls('move_window')).toEqual([{ windowId: '7:42', layout: 'full' }]);
  });

  it('pastes an emoji', async () => {
    await open();
    await type(':rocket');
    await screen.findByText('🚀');
    expect(screen.getByText('Rocket')).toBeDefined();
    await press('Enter');
    expect(calls('paste_emoji')).toEqual([{ emoji: '🚀' }]);
  });

  it('starts and stops timers', async () => {
    await open({ remove_timer: () => [] });
    await type('timer 10 min tea');
    expect(screen.getByText('Start a 10 min timer: tea')).toBeDefined();
    expect(screen.getByText(/^1 min 0\d s left$/)).toBeDefined();
    await press('ArrowDown');
    await press('Delete');
    expect(calls('remove_timer')).toEqual([{ id: 'timer_1' }]);
    await press('Enter');
    expect(calls('start_timer')).toEqual([{ seconds: 600, label: 'tea', focus: false }]);
  });

  it('saves and removes notes', async () => {
    await open({ remove_launcher_item: () => ({ ...saved, notes: [], sites: [], reminders: [] }) });
    await type('note');
    await press('Delete');
    expect(calls('remove_launcher_item')).toEqual([{ id: 'note_1' }]);
    await type('note buy a birthday card');
    await press('Enter');
    expect(calls('add_note')).toEqual([{ text: 'buy a birthday card' }]);
  });

  it('sets the volume with Enter, and steps with the arrow keys', async () => {
    await open();
    await type('volume 42');
    await press('ArrowRight');
    expect(input().value).toBe('volume 45');
    expect(calls('set_level')).toEqual([{ level: 'volume', percent: 45 }]);
    await type('volume 40');
    await press('Enter');
    expect(calls('set_level')[1]).toEqual({ level: 'volume', percent: 40 });
    await type('brightness 70');
    expect(screen.getByText('This screen’s brightness can’t be changed from here.')).toBeDefined();
  });

  it('shows the copied link as a QR code, or how to get one', async () => {
    await open({ get_copied_link: () => 'https://www.example.com/a' });
    await type('qr');
    expect(await screen.findByRole('img', { name: 'QR code' })).toBeDefined();
    expect(screen.getByText('example.com/a')).toBeDefined();
    cleanup();
    await open({ get_copied_link: () => null });
    await type('qr');
    expect(await screen.findByText('No link to show yet')).toBeDefined();
    await type('qr hello there');
    expect(screen.getByText('hello there')).toBeDefined();
  });

  it('a password is copied privately', async () => {
    await open();
    await type('password 20');
    const password = document.querySelector('.launcher-item-name')?.textContent;
    expect(password).toHaveLength(20);
    await press('Enter');
    expect(calls('copy_private_text')).toEqual([{ text: password }]);
  });
});

describe('timer window', () => {
  it('says what is over, and can start again', async () => {
    const rung = { ...timer, rung: true };
    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_timers') return [timer, rung];
      return cmd === 'extend_timer' ? [timer] : settings;
    });
    await act(async () => {
      render(<TimerWindow />);
    });
    expect(screen.getByRole('heading').textContent).toBe('Tea is ready to land!');
    expect(screen.getByText('Your 10 min are up.')).toBeDefined();
    await act(async () => fireEvent.click(screen.getByText('5 more minutes')));
    expect(calls('extend_timer')).toEqual([{ id: 'timer_1', seconds: 300 }]);
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

describe('websites, reminders, focus, on top and music', () => {
  it('opens or searches a saved website', async () => {
    await open();
    await type('amazon red shoes & socks');
    expect(selected()).toContain('Search Amazon for “red shoes & socks”');
    expect(screen.getByText('Make a new shortcut')).toBeTruthy();
    await press('Enter');
    expect(calls('open_site')).toEqual([{ id: 'site_1', words: 'red shoes & socks' }]);
    expect(labels('ban', all, [app(3, 'Bandicam')])).toEqual(['Apps', 'Your websites']);
    expect(labels('bank', { ...all, sites: undefined })).toEqual([]);
  });

  it('a word of the user wins over a built-in one', () => {
    const site = { id: 'site_3', word: 'yt', name: 'My channel', url: 'https://video.example/' };
    const found = labels('yt cats', { ...all, webSearch: true, sites: [site] });
    expect(found).toContain('Your websites');
    expect(found).not.toContain('YouTube');
    expect(labels('yt cats', { ...all, webSearch: true })).toContain('YouTube');
  });

  it('saves a reminder and removes one', async () => {
    await open({ remove_launcher_item: () => ({ ...saved, reminders: [] }) });
    await type('remind me in 10 min call mum');
    expect(selected()).toContain('Call mum');
    await press('ArrowDown');
    expect(selected()).toContain('Pay the bill');
    await press('Delete');
    expect(calls('remove_launcher_item')).toEqual([{ id: 'remind_1' }]);
    await press('Enter');
    expect(calls('add_reminder')[0]).toMatchObject({ text: 'call mum', repeat: 'never' });
  });

  it('does not save a reminder without a time or a text', async () => {
    await open();
    for (const query of ['remind me call mum', 'remind me tomorrow']) {
      await type(query);
      await press('Enter');
    }
    expect(calls('add_reminder')).toEqual([]);
  });

  it('starts a focus time of 25 minutes unless another one is typed', async () => {
    await open();
    await type('focus write the report');
    await press('Enter');
    await type('focus 50 min mail');
    await press('Enter');
    expect(calls('start_timer')).toEqual([
      { seconds: 1500, label: 'write the report', focus: true },
      { seconds: 3000, label: 'mail', focus: true },
    ]);
  });

  it('keeps the window of the user on top', async () => {
    await open();
    await type('on top');
    expect(selected()).toContain('Keep this window on top');
    await press('Enter');
    expect(calls('set_window_on_top')).toEqual([{ windowId: chrome.id, onTop: true }]);
  });

  it('shows what is playing and controls it with the keyboard', async () => {
    const music = { title: 'Above the Clouds', artist: 'The Paper Planes', playing: true, player: 'spotify', positionMs: 60000, lengthMs: 180000 };
    await open({ get_music: () => music });
    await type('music');
    expect(screen.getByText('Above the Clouds')).toBeTruthy();
    expect(screen.getByText('Playing in Spotify')).toBeTruthy();
    await press('ArrowRight');
    await press(' ');
    expect(calls('control_music')).toEqual([{ action: 'next' }, { action: 'play-pause' }]);
    expect(labels('music', all, [app(3, 'Music Maker')])).toEqual(['Apps', 'Music']);
    expect(labels('music', all, [app(3, 'Groove Music')])[0]).toBe('Apps');
  });

  it('the focus clock can be paused and stopped', async () => {
    const focus = { ...timer, id: 'timer_2', kind: 'focus' as const, label: 'Report', endsAtMs: Date.now() + 600_000 };
    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_timers') return [timer, focus];
      return cmd === 'pause_timer' ? [{ ...focus, pausedMs: 65_000 }] : [];
    });
    await act(async () => void render(<FocusWindow />));
    expect(screen.getByText('Report')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByText('Pause')));
    expect(screen.getByText('01:05')).toBeTruthy();
    expect(calls('pause_timer')).toEqual([{ id: 'timer_2', paused: true }]);
    await act(async () => void fireEvent.click(screen.getByText('Stop')));
    expect(calls('remove_timer')).toEqual([{ id: 'timer_2' }]);
    expect(clockText(3_900_000)).toBe('1:05:00');
  });

  it('a reminder says what it is about', async () => {
    const reminder = { ...timer, kind: 'reminder' as const, label: 'call mum', rung: true };
    vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => (cmd === 'list_timers' ? [reminder] : []));
    await act(async () => void render(<TimerWindow />));
    expect(screen.getByRole('heading').textContent).toBe('Call mum');
    expect(screen.getByText('DeskPilot reminder')).toBeTruthy();
  });
});

describe('bookmarks and disk space', () => {
  const GB = 1024 ** 3;
  const old = { ...invoice, id: 'file_2', name: 'setup.zip', folder: 'Downloads', bytes: 2 * GB };
  const space = {
    recycleBin: { bytes: 4 * GB, count: 12 },
    temporary: { bytes: GB / 2, count: 300 },
    oldDownloads: [old],
    biggest: [{ ...invoice, id: 'file_3', name: 'Birthday.mp4', folder: 'Videos', bytes: 6 * GB }],
  };

  it('finds bookmarks together with files and opens one', async () => {
    await open({
      search_files: () => [invoice],
      search_bookmarks: () => [{ id: 'mark_1_0', name: 'Invoice help', place: 'Firefox › Work' }],
    });
    await type('invoice');
    expect(await screen.findByText('Firefox › Work')).toBeTruthy();
    expect(selected()).toContain('Invoice help');
    await press('Enter');
    expect(calls('open_bookmark')).toEqual([{ id: 'mark_1_0' }]);
  });

  it('shows what can be freed and deletes nothing without asking', async () => {
    await open({ get_disk_space: () => space });
    await type('clean');
    expect(await screen.findByText('6.5 GB can be freed')).toBeTruthy();
    expect(screen.getByText('Videos, 6.0 GB')).toBeTruthy();
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Enter');
    expect(screen.getByRole('alertdialog').textContent).toContain('Delete 300 temporary files?');
    expect(calls('delete_temporary_files')).toEqual([]);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
    expect(calls('delete_temporary_files')).toEqual([]);
    await press('Enter');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Delete' })));
    expect(calls('delete_temporary_files')).toEqual([{ confirmed: true }]);
    expect(screen.getByText('The temporary files are gone.')).toBeTruthy();
    expect(calls('get_disk_space')).toHaveLength(2);
  });

  it('looks inside old downloads and moves one to the Recycle Bin', async () => {
    await open({ get_disk_space: () => space });
    await type('clean');
    await screen.findByText('Old downloads');
    await press('ArrowDown');
    await press('Enter');
    expect(input().value).toBe('clean downloads');
    expect(selected()).toContain('Move all 1 to the Recycle Bin');
    await press('ArrowDown');
    await press('Delete');
    expect(calls('recycle_files')).toEqual([]);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Move to the Recycle Bin' })));
    expect(calls('recycle_files')).toEqual([{ fileIds: ['file_2'], confirmed: true }]);
  });
});

describe('the welcome tour', () => {
  const openTour = async (startWithWindows = false) => {
    let done = false;
    const current = () => ({ ...settings, startWithWindows, tourDone: done });
    await open({
      get_settings: current,
      set_tour_done: (args) => {
        done = args?.done === true;
        return current();
      },
      set_start_with_windows: current,
    });
  };

  it('fills in what to try, keeps its place and ends for good', async () => {
    await openTour();
    expect(screen.getByRole('heading').textContent).toContain('Hi, I’m Pip!');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Next' })));
    await press('Enter');
    expect(input().value).toBe('12*7');
    expect(selected()).toContain('84');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Next' })));
    expect(input().value).toBe('');
    expect(screen.getByRole('heading').textContent).toBe('Now type “left”');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Skip the tour' })));
    expect(calls('set_tour_done')).toEqual([{ done: true }]);
    expect(calls('set_start_with_windows')).toEqual([]);
    expect(screen.queryByText('Now type “left”')).toBeNull();
  });

  it('offers to start with Windows at the end', async () => {
    await openTour();
    for (let i = 0; i < 4; i++) {
      await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Next' })));
    }
    expect(screen.getByRole('heading').textContent).toBe('Shall I start with Windows?');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Start with Windows' })));
    expect(calls('set_start_with_windows')).toEqual([{ enabled: true }]);
    expect(calls('set_tour_done')).toEqual([{ done: true }]);
  });
});

describe('the preview', () => {
  it('shows the selected file, and Space makes it bigger only while moving through the list', async () => {
    await open({
      get_settings: () => ({ ...settings, filePreviews: true }),
      search_files: () => [invoice, { ...invoice, id: 'file_2', name: 'invoice.txt' }],
      get_file_preview: (args) =>
        args.fileId === 'file_2'
          ? { extension: 'txt', bytes: 2048, pages: null, text: 'Total: 460', isOnline: false }
          : { extension: 'pdf', bytes: 86_016, pages: 1, text: null, isOnline: false },
      get_file_picture: () => [],
    });
    await type('invoice');
    expect(await screen.findByText('PDF, 1 page, 84.0 KB')).toBeTruthy();
    await press(' ');
    expect(document.querySelector('.launcher-preview.big')).toBeNull();
    await press('ArrowDown');
    expect(await screen.findByText('Total: 460')).toBeTruthy();
    await press(' ');
    expect(document.querySelector('.launcher-preview.big')).not.toBeNull();
    await press('Escape');
    expect(document.querySelector('.launcher-preview.big')).toBeNull();
    expect(input().value).toBe('invoice');
  });
});

describe('installing apps', () => {
  const vlc = { id: 'VideoLAN.VLC', name: 'VLC media player', publisher: 'VideoLAN', version: '3' };
  const on = { get_settings: () => ({ ...settings, appInstalls: true }) };

  it('asks winget once the user stopped typing, and installs only after a yes', async () => {
    await open({ ...on, search_installable: () => [vlc] });
    await type('install v');
    await type('install vlc');
    expect(screen.getByText('Asking winget for “vlc”…')).toBeTruthy();
    expect(await screen.findByText('VLC media player', {}, { timeout: 2000 })).toBeTruthy();
    expect(calls('search_installable')).toEqual([{ words: 'vlc' }]);
    await press('Enter');
    expect(calls('install_apps')).toEqual([]);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Install' })));
    expect(calls('install_apps')).toEqual([{ ids: ['VideoLAN.VLC'], isUpdate: false, confirmed: true }]);
  });

  it('never asks winget when it is off, and shows its errors', async () => {
    await open();
    await type('install vlc');
    await act(async () => void (await new Promise((done) => setTimeout(done, 700))));
    expect(calls('search_installable')).toEqual([]);
    const failed = { query: 'update', error: 'winget took too long.' };
    expect(groups('update', { installs: failed })[0].items).toEqual([{ kind: 'install-note', text: failed.error }]);
  });

  it('offers all updates first', () => {
    const apps = [vlc, { ...vlc, id: '7zip.7zip', name: '7-Zip' }];
    expect(groups('Update', { installs: { query: 'Update', apps } })[0].items).toHaveLength(3);
    expect(labels('install', { installs: null })).not.toContain('Install an app');
  });
});
