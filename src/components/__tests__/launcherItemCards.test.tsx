// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as tauriCore from '@tauri-apps/api/core';
import { SavedTextCard, WorkspacesCard } from '../LauncherItemCards';
import type { LauncherItemsDto } from '../../lib/ipc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const none: LauncherItemsDto = { snippets: [], workspaces: [], notes: [], sites: [], reminders: [] };
const slack = { id: 'app_1', displayName: 'Slack', sources: [], availability: 'Available', isInstalled: true };
const calls = (cmd: string) => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === cmd).map(([, args]) => args);
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function backend(answers: Record<string, unknown>) {
  vi.mocked(tauriCore.invoke).mockImplementation(async (cmd: string) => {
    const answer = cmd === 'get_launcher_items' && !(cmd in answers) ? none : answers[cmd];
    if (answer instanceof Error) throw { code: 'INVALID_INPUT', message: answer.message };
    return answer;
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('adds, changes and removes a text', async () => {
  const text = { id: 'text_1', word: 'mail', name: 'mail', text: 'hello@example.com' };
  backend({ save_snippet: { ...none, snippets: [text] }, remove_launcher_item: none });
  await act(async () => void render(<SavedTextCard />));
  await click('+ Add text');
  fill('Word to type', 'mail');
  fill('Text', 'hello@example.com');
  await click('Save');
  expect(calls('save_snippet')).toEqual([{ id: null, word: 'mail', name: 'mail', text: 'hello@example.com' }]);
  await click('Edit mail');
  fill('Name', 'My address');
  await click('Save');
  expect(calls('save_snippet')[1]).toMatchObject({ id: 'text_1', name: 'My address' });
  await click('Edit mail');
  await click('Remove');
  expect(calls('remove_launcher_item')).toEqual([{ id: 'text_1' }]);
  expect(screen.queryByText('hello@example.com')).toBeNull();
});

it('keeps what was typed when saving fails', async () => {
  backend({ save_snippet: new Error('Add some text.') });
  await act(async () => void render(<SavedTextCard />));
  await click('+ Add text');
  fill('Word to type', 'mail');
  await click('Save');
  expect(screen.getByRole('alert').textContent).toBe('Add some text.');
  expect((screen.getByLabelText('Word to type') as HTMLInputElement).value).toBe('mail');
});

it('builds a workspace from apps and picked folders, in the chosen order', async () => {
  const folder = { kind: 'folder', id: 'fold_1', name: 'Projects' };
  backend({ list_applications: [slack], pick_workspace_folder: folder, save_workspace: none });
  await act(async () => void render(<WorkspacesCard />));
  await click('+ Add a workspace');
  fill('Word to type', 'work');
  await click('+ Add an app');
  await click('Slack');
  await click('+ Add a folder');
  await click('+ Add a folder');
  expect(screen.getAllByText('Projects folder')).toHaveLength(1);
  await click('Move Projects up');
  await click('Save');
  expect(calls('save_workspace')).toEqual([{ id: null, word: 'work', name: 'work', itemIds: ['fold_1', 'app_1'] }]);
});
