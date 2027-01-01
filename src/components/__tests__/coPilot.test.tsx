// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauriCore from '@tauri-apps/api/core';
import type { ApplicationDto, LaunchHistoryEntryDto, ProcessDto } from '../../lib/ipc';
import { CoPilot, HEAVIEST_CHECK_MS, POKE_LINE_MS, type CoPilotProps } from '../CoPilot';
import { getPilotRank, getPipMood, setPipEnabled } from '../pipRules';
import { getSkyPeriod } from '../../lib/sky';
import { HomeView } from '../HomeView';
import { findHeaviestProgram, findUsualApp } from '../pipTips';
import { ProcessMonitor } from '../ProcessMonitor';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const at = (h: number) => new Date(2026, 0, 1, h);
const base: CoPilotProps = {
  applications: [],
  history: [],
  drives: [],
  onOpenApp: vi.fn(),
  onShowProcess: vi.fn(),
  onShowSystem: vi.fn(),
  onFreeSpace: vi.fn(),
  launching: false,
  justLaunched: false,
  cpuHistory: [],
  memoryPercent: null,
  now: at(14),
};
const pip = (props: Partial<CoPilotProps> = {}) => <CoPilot {...base} {...props} />;
const mood = () => screen.getByRole('region', { name: 'Pip, your co-pilot' }).getAttribute('data-mood');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setPipEnabled(true);
  vi.mocked(tauriCore.invoke).mockReset();
});

describe('Pip rules', () => {
  it('the sky follows the local hour', () => {
    expect([4, 5, 11, 12, 17, 18, 21, 22].map((h) => getSkyPeriod(at(h)))).toEqual([
      'night', 'morning', 'morning', 'day', 'day', 'evening', 'evening', 'night',
    ]);
  });

  it('ranks change exactly at their number of flights', () => {
    expect(getPilotRank(0)).toEqual({ level: 0, toNext: 10 });
    expect(getPilotRank(9)).toEqual({ level: 0, toNext: 1 });
    expect(getPilotRank(10)).toEqual({ level: 1, toNext: 40 });
    expect(getPilotRank(1000)).toEqual({ level: 4, toNext: null });
  });

  it('needs a sustained load to feel hot, and launches come first', () => {
    const input = { launching: false, justLaunched: false, flights: 3, memoryPercent: 50, period: 'day' as const };
    expect(getPipMood({ ...input, cpuHistory: [100] })).toBe('calm');
    expect(getPipMood({ ...input, cpuHistory: [5, 5, 100] })).toBe('calm');
    expect(getPipMood({ ...input, cpuHistory: [5, 90, 90, 90] })).toBe('hot');
    expect(getPipMood({ ...input, cpuHistory: [], memoryPercent: 95 })).toBe('heavy');
    expect(getPipMood({ ...input, cpuHistory: [], period: 'night' })).toBe('asleep');
    expect(getPipMood({ ...input, cpuHistory: [90, 90, 90], launching: true })).toBe('takeoff');
    expect(getPipMood({ ...input, cpuHistory: [], justLaunched: true, flights: 10 })).toBe('promoted');
  });
});

describe('Pip on Home', () => {
  beforeEach(() => vi.useFakeTimers());

  it('answers a click, wakes up at night, then goes back to sleep', () => {
    render(pip({ now: at(23) }));
    expect(mood()).toBe('asleep');
    fireEvent.click(screen.getByRole('button', { name: 'Say hi to Pip' }));
    expect(mood()).toBe('calm');
    expect(screen.getByRole('status').textContent).toBe('Barrel roll!');
    fireEvent.click(screen.getByRole('button', { name: 'Say hi to Pip' }));
    expect(screen.getByRole('status').textContent).toBe('Hey, that tickles!');
    act(() => vi.advanceTimersByTime(POKE_LINE_MS));
    expect(mood()).toBe('asleep');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('does not announce mood changes nobody asked for', () => {
    const { rerender } = render(pip());
    rerender(pip({ cpuHistory: [95, 95, 95] }));
    expect(screen.getByText('Phew! The processor is working hard.')).toBeDefined();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('counts every launch in the history as a flight, and can be turned off', () => {
    const props = {
      applications: [], hasDiscovered: true, historyLoaded: true, historyError: null, activeLaunch: null,
      onOpenApp: vi.fn(), onShowApp: vi.fn(), onShowApps: vi.fn(), onShowSystem: vi.fn(), onFreeSpace: vi.fn(), onShowProcess: vi.fn(), onClearHistory: vi.fn(),
      history: [
        { applicationId: 'a', displayName: 'A', launchedAtMs: 1, launchCount: 9 },
        { applicationId: 'b', displayName: 'B', launchedAtMs: 1, launchCount: 3 },
      ],
      nowMs: at(14).getTime(),
    };
    render(<HomeView {...props} />);
    expect(screen.getByText('12 flights')).toBeDefined();
    expect(screen.getByText('38 to Captain')).toBeDefined();
    act(() => setPipEnabled(false));
    expect(screen.queryByRole('region', { name: 'Pip, your co-pilot' })).toBeNull();
    expect(localStorage.getItem('deskpilot.pip')).toBe('off');
  });
});

const process = (name: string, mb: number, cpu: number | null, pid = 10): ProcessDto => ({
  id: `v1:${pid}:${name}:${mb}`, pid, parentPid: 1, name, executablePath: null, createdAt: null,
  workingSetBytes: mb * 1024 * 1024, cpuTimeMs: null, cpuPercentTenths: cpu, sessionId: 1, accessStatus: 'full',
} as unknown as ProcessDto);
const listing = [process('Memory Compression', 4000, 900), process('chrome.exe', 400, 100), process('chrome.exe', 400, 100, 11), process('game.exe', 700, 150)];

const spotify: ApplicationDto = { id: 'spotify', displayName: 'Spotify', sources: [], availability: 'Available', isInstalled: true };
/** Opened `times` sittings at the UTC hour of `when`, last time a day ago. */
const habit = (when: Date, times: number, elsewhere = 0): LaunchHistoryEntryDto => {
  const hourCounts = Array(24).fill(0);
  hourCounts[when.getUTCHours()] = times;
  hourCounts[(when.getUTCHours() + 12) % 24] = elsewhere;
  return { applicationId: 'spotify', displayName: 'Spotify', launchedAtMs: when.getTime() - 86_400_000, launchCount: 9, hourCounts };
};

describe('Pip tips', () => {
  beforeEach(() => vi.useFakeTimers());

  it('adds up the processes of a program and skips Windows itself', () => {
    expect(findHeaviestProgram(listing, 'memory')).toEqual({ name: 'chrome.exe', sortBy: 'memory' });
    expect(findHeaviestProgram(listing, 'cpuNow')).toEqual({ name: 'chrome.exe', sortBy: 'cpuNow' });
    expect(findHeaviestProgram([process('tiny.exe', 20, 5)], 'memory')).toBeNull();
    expect(findHeaviestProgram([process('new.exe', 20, null)], 'cpuNow')).toBeNull();
  });

  it('suggests an app only for a clear habit, near its hour, when not just opened', () => {
    const now = at(20);
    const apps = [spotify];
    expect(findUsualApp([habit(now, 3)], apps, now)?.displayName).toBe('Spotify');
    expect(findUsualApp([habit(now, 3)], apps, at(21))?.displayName).toBe('Spotify');
    expect(findUsualApp([habit(now, 3)], apps, at(15))).toBeNull();
    expect(findUsualApp([habit(now, 2)], apps, now)).toBeNull();
    expect(findUsualApp([habit(now, 3, 10)], apps, now)).toBeNull();
    expect(findUsualApp([{ ...habit(now, 3), launchedAtMs: now.getTime() - 3_600_000 }], apps, now)).toBeNull();
    expect(findUsualApp([habit(now, 3)], [], now)).toBeNull();
    expect(findUsualApp([{ ...habit(now, 3), hourCounts: undefined }], apps, now)).toBeNull();
  });

  it('names the program behind a busy PC, and lists processes only then', async () => {
    vi.mocked(tauriCore.invoke).mockResolvedValue({ processes: listing, totalProcesses: 4, capturedAtMs: 1, isTruncated: false });
    const onShowProcess = vi.fn();
    const { rerender } = render(pip({ onShowProcess }));
    expect(tauriCore.invoke).not.toHaveBeenCalled();

    rerender(pip({ onShowProcess, memoryPercent: 95 }));
    await act(async () => {});
    expect(screen.getByText('Heavy cargo! Google Chrome is using the most memory.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(onShowProcess).toHaveBeenCalledWith({ name: 'chrome.exe', sortBy: 'memory' });

    rerender(pip({ onShowProcess }));
    const callsWhenCalm = vi.mocked(tauriCore.invoke).mock.calls.length;
    await act(async () => vi.advanceTimersByTime(HEAVIEST_CHECK_MS * 3));
    expect(vi.mocked(tauriCore.invoke).mock.calls.length).toBe(callsWhenCalm);
    expect(screen.queryByText(/Google Chrome/)).toBeNull();
  });

  it('warns about a full drive, then moves on to a habit when told "Not now"', () => {
    const now = at(23);
    const onOpenApp = vi.fn();
    const onFreeSpace = vi.fn();
    const onShowSystem = vi.fn();
    const drive = { rootPath: 'C:\\', volumeName: '', fileSystem: 'NTFS', totalBytes: 100 * 1024 ** 3, availableBytes: 4 * 1024 ** 3, usedBytes: 96 * 1024 ** 3, usedPercent: 96 };
    const { unmount } = render(pip({ onShowSystem, drives: [{ ...drive, rootPath: 'D:\\' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(onShowSystem).toHaveBeenCalledTimes(1);
    unmount();
    render(pip({ now, onOpenApp, onFreeSpace, drives: [drive], applications: [spotify], history: [habit(now, 4)] }));
    expect(screen.getByText('Drive C: is almost full: 4.0 GB left.')).toBeDefined();
    expect(mood()).toBe('calm');
    fireEvent.click(screen.getByRole('button', { name: 'Free up space' }));
    expect(onFreeSpace).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.getByText('You usually open Spotify around now.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(onOpenApp).toHaveBeenCalledWith('spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(mood()).toBe('asleep');
  });

  it('Processes opens searched and sorted by what Pip pointed at', () => {
    render(<ProcessMonitor autoFetch={false} focus={{ name: 'game.exe', sortBy: 'cpuNow' }}
      initialData={{ processes: listing, totalProcesses: 4, capturedAtMs: 1, isTruncated: false }} />);
    expect((document.getElementById('process-search-input') as HTMLInputElement).value).toBe('game.exe');
    expect(screen.queryByText('chrome.exe')).toBeNull();
  });
});
