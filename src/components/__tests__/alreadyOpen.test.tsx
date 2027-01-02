// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LauncherApp } from '../../launcher/LauncherApp';
import type { ApplicationDto, OpenWindowDto } from '../../lib/ipc';
import { getWhenOpen, groupByApp, setWhenOpen } from '../../lib/openApps';
import { ApplicationCatalog } from '../ApplicationCatalog';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const id = (n: number) => `app_${String(n).padStart(32, '0')}`;
const app = (n: number, displayName: string): ApplicationDto => ({
  id: id(n), displayName, sources: ['StartMenu'], availability: 'Available', isInstalled: true,
});
const win = (n: number, title: string, applicationId: string | null): OpenWindowDto => ({
  id: `win_${n}_1`, title, appName: null, applicationId, onTop: false,
});
const notepad = app(1, 'Notepad');
const paint = app(2, 'Paint');
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);
let windows: OpenWindowDto[];
let canSwitch: boolean;

beforeEach(() => {
  localStorage.clear();
  windows = [win(1, 'notes.txt', notepad.id), win(2, 'todo.txt', notepad.id), win(3, 'Other', null)];
  canSwitch = true;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === 'list_open_windows') return windows;
    if (command === 'list_applications') return [notepad, paint];
    if (command === 'switch_to_window' && !canSwitch) throw { code: 'NOT_FOUND', message: 'Closed.' };
    if (command === 'launch_application') return { applicationId: notepad.id, processId: 5 };
    return null;
  });
});
afterEach(cleanup);

const openList = () =>
  act(async () => void render(<ApplicationCatalog initialApplications={[notepad, paint]} activeView="applications" />));
const row = (a: ApplicationDto) => screen.getByTestId(`app-card-${a.id}`);
const enterOn = (a: ApplicationDto) => act(async () => void fireEvent.keyDown(row(a), { key: 'Enter' }));
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

describe('apps that are already open', () => {
  it('groups windows by app', () => {
    expect([...groupByApp(windows)].map(([a, w]) => [a, w.length])).toEqual([[notepad.id, 2]]);
  });

  it('marks them in the list and can show only those', async () => {
    await openList();
    expect(row(notepad).textContent).toContain('2 windows open');
    expect(row(paint).textContent).not.toContain('open');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Open now/ })));
    expect(screen.queryByTestId(`app-card-${paint.id}`)).toBeNull();
  });

  it('asks before opening one again, and opens the others right away', async () => {
    await openList();
    await enterOn(paint);
    expect(calls('launch_application')).toEqual([{ applicationId: paint.id }]);
    await enterOn(notepad);
    expect(calls('launch_application')).toHaveLength(1);
    const dialog = screen.getByRole('dialog', { name: 'Notepad is already open' });
    expect(within(dialog).getByRole('button', { name: 'Switch to it' })).toBe(document.activeElement);
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Switch to it' })));
    expect(calls('switch_to_window')).toEqual([{ windowId: 'win_1_1' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getWhenOpen()).toBe('ask');
  });

  it('opens another window when asked to', async () => {
    await openList();
    await enterOn(notepad);
    const dialog = screen.getByRole('dialog');
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Open another window' })));
    expect(calls('launch_application')).toEqual([{ applicationId: notepad.id }]);
    expect(calls('switch_to_window')).toEqual([]);
  });

  it('remembers not to ask again', async () => {
    await openList();
    await enterOn(notepad);
    fireEvent.click(screen.getByRole('checkbox'));
    await click('Switch to it');
    expect(getWhenOpen()).toBe('switch');
    await enterOn(notepad);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('switch_to_window')).toHaveLength(2);
  });

  it('opens the app when its window was just closed', async () => {
    canSwitch = false;
    await openList();
    await click('Switch to Notepad');
    await waitFor(() => expect(calls('launch_application')).toEqual([{ applicationId: notepad.id }]));
  });

  it('shows one of its windows from the details', async () => {
    await openList();
    await click('Show todo.txt');
    expect(calls('switch_to_window')).toEqual([{ windowId: 'win_2_1' }]);
  });
});

describe('an open app in the quick launcher', () => {
  const search = async (text: string, key: object) => {
    await act(async () => void render(<LauncherApp />));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: text } });
    await screen.findByText('Already open');
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter', ...key }));
  };

  it('is shown with Enter', async () => {
    await search('notepad', {});
    expect(calls('switch_to_window')).toEqual([{ windowId: 'win_1_1' }]);
    expect(calls('launch_application')).toEqual([]);
  });

  it('gets another window with Ctrl+Enter', async () => {
    await search('notepad', { ctrlKey: true });
    expect(calls('launch_application')).toEqual([{ applicationId: notepad.id }]);
  });

  it('opens again with Enter when the user chose that', async () => {
    setWhenOpen('again');
    await search('notepad', {});
    expect(calls('launch_application')).toEqual([{ applicationId: notepad.id }]);
  });
});
