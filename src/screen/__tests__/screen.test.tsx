// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickedColors, rememberColor } from '../../lib/pickedColors';
import { areaBetween, hexColor, isClick, screenshotName } from '../marks';
import { DONE_MS, ScreenWindow } from '../ScreenWindow';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command);

async function open(tool: string, answers: Record<string, unknown> = {}) {
  window.history.replaceState(null, '', `/?window=screen&tool=${tool}`);
  invoke.mockImplementation(async (command: string) =>
    command === 'get_screen_copy' ? new Uint8Array([1]).buffer : (answers[command] ?? null)
  );
  await act(async () => void render(<ScreenWindow />));
}

beforeEach(() => {
  invoke.mockReset();
  localStorage.clear();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2048, height: 1536, close: () => {} }));
  // jsdom has no canvas: drawing is skipped, files are made up.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: (_, key) => (key === 'getImageData' ? () => ({ data: [242, 116, 95, 255] }) : () => {}), set: () => true }) as never
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['png'])));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('areas and names', () => {
  it('works in every direction and stays on the screen', () => {
    expect(areaBetween([50, 60], [10, -5], { width: 100, height: 100 })).toEqual({ x: 10, y: 0, width: 40, height: 60 });
    expect(areaBetween([50, 60], [900, 900], { width: 100, height: 100 })).toEqual({ x: 50, y: 60, width: 50, height: 40 });
    expect(isClick({ x: 0, y: 0, width: 5, height: 500 }, 1)).toBe(true);
    expect(isClick({ x: 0, y: 0, width: 40, height: 40 }, 2)).toBe(false);
  });

  it('writes colours and file names', () => {
    expect(hexColor([242, 5, 95])).toBe('#F2055F');
    expect(screenshotName(new Date(2027, 0, 4, 9, 5, 7))).toBe('Screenshot 2027-01-04 09.05.07.png');
  });

  it('remembers five colours, each once', () => {
    ['#000001', '#000002', '#000003', '#000004', '#000005', '#000006', '#000003'].forEach(rememberColor);
    expect(pickedColors()).toEqual(['#000003', '#000006', '#000005', '#000004', '#000002']);
    localStorage.setItem('deskpilot.colors', '["red", 4]');
    expect(pickedColors()).toEqual([]);
  });
});

describe('the tools', () => {
  it('shows itself only once the screen is there, and Esc closes it', async () => {
    await open('color');
    expect(calls('show_screen_tool')).toHaveLength(1);
    await act(async () => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(calls('close_screen_tool')).toHaveLength(1);
  });

  it('copies the colour under the pointer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await open('color');
    expect(screen.getByText('#F2745F')).toBeTruthy();
    await act(async () => void fireEvent.keyDown(window, { key: 'Enter' }));
    expect(writeText).toHaveBeenCalledWith('#F2745F');
    expect(pickedColors()).toEqual(['#F2745F']);
    expect(calls('close_screen_tool')).toHaveLength(1);
  });

  it('copies text, says so in a small window and goes away', async () => {
    await open('text', { copy_text_from_picture: 'Wi-Fi: cafe-guest' });
    vi.useFakeTimers();
    const area = document.querySelector('.screen-area')!;
    await act(async () => void fireEvent.pointerDown(area, { button: 0, clientX: 10, clientY: 10 }));
    await act(async () => void fireEvent.pointerUp(area));
    await act(async () => {});
    await vi.waitFor(() => expect(screen.getByText('Wi-Fi: cafe-guest')).toBeTruthy());
    expect(calls('shrink_screen_tool')).toHaveLength(1);
    await act(async () => void vi.advanceTimersByTime(DONE_MS));
    expect(calls('close_screen_tool')).toHaveLength(1);
  });

  it('takes the whole screen with a click and stays open when saving is cancelled', async () => {
    await open('screenshot', { save_picture: false });
    const area = document.querySelector('.screen-area')!;
    await act(async () => void fireEvent.pointerDown(area, { button: 0, clientX: 10, clientY: 10 }));
    await act(async () => void fireEvent.pointerUp(area));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await vi.waitFor(() => expect(calls('save_picture')).toHaveLength(1));
    expect(calls('save_picture')[0][2].headers['x-file-name']).toMatch(/^Screenshot [\d .-]+\.png$/);
    expect(calls('close_screen_tool')).toHaveLength(0);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Copy' })));
    await vi.waitFor(() => expect(calls('copy_picture')).toHaveLength(1));
    await vi.waitFor(() => expect(calls('close_screen_tool')).toHaveLength(1));
  });
});
