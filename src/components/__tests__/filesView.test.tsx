// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BatchChangeDto, BatchFilesDto } from '../../lib/ipc';
import { FilesView } from '../FilesView';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);
const chosen: BatchFilesDto = { names: ['a.png', 'b.png'], bytes: 4 * 1024 ** 2, allPictures: true, canUndo: false };
const none: BatchFilesDto = { names: [], bytes: 0, allPictures: false, canUndo: true };
let files: BatchFilesDto;

beforeEach(() => {
  files = { ...none, canUndo: false };
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { change: BatchChangeDto }) => {
    switch (command) {
      case 'get_batch_files':
        return files;
      case 'pick_batch_files':
        return (files = chosen);
      case 'preview_batch':
        if (args?.change.name === 'taken') throw { code: 'INVALID_INPUT', message: '“taken 1.png” already exists. Choose another name.' };
        return [1, 2].map((n) => `${args?.change.name || 'x'} ${n}.jpg`);
      case 'run_batch':
        files = none;
        return { changed: 2, skipped: [], bytes: 1024 ** 2 };
      case 'undo_batch':
        return (files = { ...none, canUndo: false });
      default:
        return null;
    }
  });
});
afterEach(cleanup);

const open = async () => {
  await act(async () => void render(<FilesView />));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Choose files' })));
};
const change = (label: string, value: string) =>
  act(async () => void fireEvent.change(screen.getByLabelText(label), { target: { value } }));

describe('many files at once', () => {
  it('shows every new name before anything happens, then can undo it', async () => {
    await open();
    const run = () => screen.getByRole('button', { name: 'Change 2 files' }) as HTMLButtonElement;
    expect(run().disabled).toBe(true);
    await change('New name', 'Holiday');
    await change('Picture type', 'jpg');
    expect(await screen.findByText('Holiday 2.jpg')).toBeTruthy();
    expect(calls('run_batch')).toEqual([]);
    await act(async () => void fireEvent.click(run()));
    expect(calls('run_batch')).toEqual([{ change: { name: 'Holiday', newType: 'jpg', maxWidth: null } }]);
    expect(screen.getByRole('status').textContent).toBe('2 files changed. 4.0 MB became 1.0 MB. Your originals are kept.');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo last time' })));
    expect(calls('undo_batch')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Undo last time' })).toBeNull();
  });

  it('says why a name can’t be used and changes nothing', async () => {
    await open();
    await change('New name', 'taken');
    expect((await screen.findByRole('alert')).textContent).toContain('already exists');
    expect((screen.getByRole('button', { name: 'Change 2 files' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
