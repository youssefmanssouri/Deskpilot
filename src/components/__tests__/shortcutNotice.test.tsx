// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShortcutNotice } from '../ShortcutNotice';
import { deskpilotApi } from '../../lib/ipc';

const show = (shortcut: Parameters<typeof ShortcutNotice>[0]['shortcut']) => {
  const onChanged = vi.fn();
  const onChoose = vi.fn();
  render(<ShortcutNotice shortcut={shortcut} onChanged={onChanged} onChoose={onChoose} />);
  return { onChanged, onChoose };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ShortcutNotice', () => {
  it('stays away while the chosen shortcut works', () => {
    show({ accelerator: 'Ctrl+Alt+Space', registered: true, replaces: null, message: null });
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('names the shortcut that works and keeps it on request', async () => {
    const save = vi.spyOn(deskpilotApi, 'setLauncherShortcut').mockResolvedValue({} as never);
    const { onChanged } = show({
      accelerator: 'Alt+Shift+Space',
      registered: true,
      replaces: 'Ctrl+Alt+Space',
      message: 'Another app is using Ctrl+Alt+Space. Press Alt+Shift+Space instead.',
    });
    expect(screen.getByText('Press Alt+Shift+Space to open the quick launcher')).toBeTruthy();
    expect(screen.getByText('Another app on this PC is using Ctrl+Alt+Space.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep Alt+Shift+Space' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith('Alt+Shift+Space');
  });

  it('leads to Settings when no shortcut works', () => {
    const { onChoose } = show({ accelerator: 'Ctrl+Alt+Space', registered: false, message: 'Taken.' });
    expect(screen.getByText('Taken.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Keep/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another' }));
    expect(onChoose).toHaveBeenCalled();
  });
});
