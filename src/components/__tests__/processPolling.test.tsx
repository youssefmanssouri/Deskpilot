// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { ProcessMonitor } from '../ProcessMonitor';
import * as tauriCore from '@tauri-apps/api/core';
import type { ProcessListResultDto } from '../../lib/ipc';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const result = (cpuPercentTenths: number | null): ProcessListResultDto => ({
  processes: [
    {
      id: 'v1:1000:abc',
      pid: 1000,
      parentPid: 1,
      name: 'code.exe',
      executablePath: null,
      createdAt: null,
      workingSetBytes: 1024,
      cpuTimeMs: 10,
      cpuPercentTenths,
      sessionId: 1,
      status: 'full',
    },
  ],
  totalProcesses: 1,
  capturedAtMs: 1,
  isTruncated: false,
});

const listCalls = () => vi.mocked(tauriCore.invoke).mock.calls.filter(([c]) => c === 'list_processes').length;

const setHidden = (hidden: boolean) =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });

describe('ProcessMonitor polling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setHidden(false);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setHidden(false);
  });

  it('refreshes on the interval so CPU % fills in, without flashing the Refresh button', async () => {
    vi.mocked(tauriCore.invoke).mockResolvedValueOnce(result(null)).mockResolvedValue(result(125));
    render(<ProcessMonitor pollingIntervalMs={5000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listCalls()).toBe(1);
    expect(screen.getByRole('button', { name: /refresh/i }).textContent).toContain('Refresh');

    let sawUpdating = false;
    vi.mocked(tauriCore.invoke).mockImplementation(async () => {
      sawUpdating ||= (screen.queryByRole('button', { name: /refresh/i })?.textContent ?? '').includes('Updating');
      return result(125);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(listCalls()).toBe(2);
    expect(sawUpdating).toBe(false);
    expect(screen.getByText('12.5 %')).toBeDefined();
  });

  it('does not poll while the window is hidden', async () => {
    vi.mocked(tauriCore.invoke).mockResolvedValue(result(0));
    render(<ProcessMonitor pollingIntervalMs={5000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    setHidden(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(listCalls()).toBe(1);
  });

  it('never starts a poll while the previous request is still running', async () => {
    vi.mocked(tauriCore.invoke).mockResolvedValueOnce(result(0));
    render(<ProcessMonitor pollingIntervalMs={5000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    vi.mocked(tauriCore.invoke).mockImplementation(() => new Promise(() => {})); // never settles
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(listCalls()).toBe(2); // one stuck poll, no pile-up behind it
  });

  it('a manual Refresh still shows that it is updating', async () => {
    vi.mocked(tauriCore.invoke).mockResolvedValueOnce(result(0));
    render(<ProcessMonitor />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    vi.mocked(tauriCore.invoke).mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    });
    const button = screen.getByRole('button', { name: 'Refresh process list' }) as HTMLButtonElement;
    expect(button.textContent).toContain('Updating');
    expect(button.disabled).toBe(true);
  });
});
