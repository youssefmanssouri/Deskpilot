// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiskSpaceDto, SizedFileDto } from '../../lib/ipc';
import { FreeSpaceCard } from '../FreeSpaceCard';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);
const file = (id: string, mb: number): SizedFileDto => ({
  id, name: `${id}.zip`, folder: 'Downloads', isFolder: false, canOpen: true, bytes: mb * 1024 ** 2,
});
const space: DiskSpaceDto = {
  recycleBin: { bytes: 3 * 1024 ** 2, count: 1 },
  temporary: { bytes: 2 * 1024 ** 2, count: 7 },
  oldDownloads: [file('a', 30), file('b', 20), file('c', 10)],
  biggest: [],
};
let failure: unknown;

beforeEach(() => {
  failure = null;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === 'get_disk_space') return space;
    if (failure) throw failure;
    return null;
  });
});
afterEach(cleanup);

const open = () => act(async () => void render(<FreeSpaceCard />));
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

describe('free up space', () => {
  it('moves only the chosen files to the Recycle Bin, then looks again', async () => {
    await open();
    expect(screen.getByText('60.0 MB')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose big files' }) as HTMLButtonElement).disabled).toBe(true);
    await click('Choose old downloads');
    const move = screen.getByRole('button', { name: 'Move 0 files to the Recycle Bin' }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Choose all'));
    fireEvent.click(screen.getByLabelText(/^b\.zip/));
    expect(calls('recycle_files')).toEqual([]);
    await click('Move 2 files to the Recycle Bin');
    expect(calls('recycle_files')).toEqual([{ fileIds: ['a', 'c'], confirmed: true }]);
    expect(calls('get_disk_space')).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toBe('Moved to the Recycle Bin.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before deleting for good, and Cancel deletes nothing', async () => {
    await open();
    for (const [button, title] of [
      ['Delete temporary files', 'Delete 7 temporary files?'],
      ['Empty the Recycle Bin', 'Empty the recycle bin?'],
    ]) {
      await click(button);
      expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
      await click('Cancel');
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(calls('delete_temporary_files')).toEqual([]);
    expect(calls('run_pc_command')).toEqual([]);

    await click('Delete temporary files');
    await click('Delete');
    expect(calls('delete_temporary_files')).toEqual([{ confirmed: true }]);
    await click('Empty the Recycle Bin');
    await click('Empty it');
    expect(calls('run_pc_command')).toEqual([{ commandId: 'empty-bin', confirmed: true }]);
  });

  it('says why something could not be deleted', async () => {
    await open();
    failure = { code: 'OPERATION_FAILED', message: 'Not everything could be moved to the Recycle Bin.' };
    await click('Choose old downloads');
    fireEvent.click(screen.getByLabelText('Choose all'));
    await click('Move 3 files to the Recycle Bin');
    expect(screen.getByRole('alert').textContent).toBe('Not everything could be moved to the Recycle Bin.');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
