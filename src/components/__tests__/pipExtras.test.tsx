// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPipOutfit } from '../../lib/pipOutfit';
import { PipOutfits } from '../PipOutfits';
import { WeekCard } from '../WeekCard';
import { getWeekStats } from '../weekStats';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const HOUR = 3_600_000;
const now = new Date(2027, 0, 14, 15, 30);
const hoursAgo = (hours: number) => Math.floor(now.getTime() / HOUR) - hours;
const history = [
  { applicationId: 'a', displayName: 'Slack', launchedAtMs: 0, launchCount: 60, week: [[hoursAgo(1), 2], [hoursAgo(48), 5]] as [number, number][] },
  { applicationId: 'b', displayName: 'Firefox', launchedAtMs: 0, launchCount: 3, week: [[hoursAgo(49), 1], [hoursAgo(200), 90]] as [number, number][] },
  { applicationId: 'c', displayName: 'Old', launchedAtMs: 0, launchCount: 9 },
];

beforeEach(() => {
  invoke.mockReset();
  applyPipOutfit('aviator');
});

afterEach(cleanup);

describe('my week', () => {
  it('counts only the last seven days', () => {
    const stats = getWeekStats(history, now);
    expect(stats.flights).toBe(8);
    expect(stats.mostOpened).toBe('Slack');
    expect(stats.busiestDay?.getDate()).toBe(12);
    expect(getWeekStats([], now)).toEqual({ flights: 0, busiestDay: null, mostOpened: null });
  });

  it('describes the picture in words', () => {
    render(<WeekCard history={history} now={now} onClose={() => {}} />);
    const picture = screen.getByRole('img', { hidden: true }).getAttribute('aria-label');
    expect(picture).toContain('8 flights this week');
    expect(picture).toContain('most opened: Slack');
    expect(picture).toContain('rank: Captain');
  });
});

describe('outfits', () => {
  it('unlocks with flights and remembers the choice', async () => {
    invoke.mockResolvedValue({ theme: 'system', glassEffect: true, pipOutfit: 'captain' });
    render(<PipOutfits flights={49} onClose={() => {}} />);
    const outfit = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLButtonElement;
    expect(outfit(/Winter/).textContent).toContain('1 flight to go');
    expect(outfit(/Winter/).disabled).toBe(true);
    expect(outfit(/Aviator/).getAttribute('aria-checked')).toBe('true');
    await act(async () => void fireEvent.click(outfit(/Captain/)));
    expect(invoke).toHaveBeenCalledWith('set_pip_outfit', { outfit: 'captain' });
    expect(outfit(/Captain/).textContent).toContain('Wearing now');
  });
});
