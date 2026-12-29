// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoPilot, POKE_LINE_MS, type CoPilotProps } from '../CoPilot';
import { getPilotRank, getPipMood, getSkyPeriod, setPipEnabled } from '../pipRules';
import { HomeView } from '../HomeView';

const at = (h: number) => new Date(2026, 0, 1, h);
const base: CoPilotProps = {
  flights: 0,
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
      onOpenApp: vi.fn(), onShowApp: vi.fn(), onShowApps: vi.fn(), onShowSystem: vi.fn(), onClearHistory: vi.fn(),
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
