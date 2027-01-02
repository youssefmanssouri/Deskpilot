// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAppearance } from '../../lib/appearance';
import { OpeningScene, planFlight } from '../OpeningScene';
import { setPipEnabled } from '../pipRules';

const scene = () => document.querySelector('.opening');
const stage = () => document.documentElement.dataset.opening;

/** jsdom has no AnimationEvent: React then listens to the prefixed event, and the name is added by hand. */
function endAnimation(target: Element, animationName: string) {
  fireEvent(target, Object.assign(new Event('webkitAnimationEnd', { bubbles: true }), { animationName }));
}

/** Renders next to the sidebar logo that the scene is placed from, and waits for the start. */
function open() {
  const view = render(
    <>
      <svg className="app-brand-icon" />
      <OpeningScene />
    </>
  );
  act(() => void vi.advanceTimersByTime(900));
  return view;
}

describe('OpeningScene', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    setPipEnabled(true);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('plays with Pip and the name, hidden from screen readers', () => {
    open();
    expect(stage()).toBe('playing');
    expect(scene()?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('.opening-name')?.textContent).toBe('DeskPilot');
    expect(document.querySelector('.opening-pip')).not.toBeNull();
  });

  it('removes itself and shows the app when its last animation ends', () => {
    open();
    endAnimation(document.querySelector('.opening-lockup')!, 'opening-dock');
    expect(scene()).not.toBeNull();
    endAnimation(scene()!, 'opening-end');
    expect(scene()).toBeNull();
    expect(stage()).toBeUndefined();
  });

  it('never keeps the app hidden, even if its animations do not run', () => {
    open();
    act(() => void vi.advanceTimersByTime(4000));
    expect(scene()).toBeNull();
    expect(stage()).toBeUndefined();
  });

  it('hurries its own animations along on a click or a key, and no others', () => {
    const own = { animationName: 'opening-dock', updatePlaybackRate: vi.fn() };
    const other = { animationName: 'sky-drift', updatePlaybackRate: vi.fn() };
    document.getAnimations = () => [own, other] as unknown as Animation[];
    open();
    fireEvent.pointerDown(window);
    fireEvent.keyDown(window, { key: 'a' });
    expect(own.updatePlaybackRate).toHaveBeenCalledTimes(2);
    expect(other.updatePlaybackRate).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, 'getAnimations');
  });

  it('also plays when animations are off in Windows', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    open();
    expect(stage()).toBe('playing');
    // That its animations really run then is checked in the real app (capture-screenshots.mjs).
  });

  it('is not shown when it is switched off in Settings', () => {
    applyAppearance({ theme: 'system', glassEffect: true, openingAnimation: false });
    open();
    expect(scene()).toBeNull();
    expect(stage()).toBeUndefined();
    applyAppearance({ theme: 'system', glassEffect: true, openingAnimation: true });
    open();
    expect(scene()).not.toBeNull();
  });

  it('is not shown when the window starts hidden', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    open();
    expect(scene()).toBeNull();
    expect(stage()).toBeUndefined();
  });

  it('plays when Windows shows the window a moment late, but not when it comes from the tray later', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const show = () => {
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    open();
    act(() => void vi.advanceTimersByTime(2000));
    show();
    expect(scene()).not.toBeNull();
    cleanup();
    hidden.mockReturnValue(true);
    open();
    act(() => void vi.advanceTimersByTime(60_000));
    show();
    expect(scene()).toBeNull();
  });

  it('plays when the window appears between drawing the page and listening for it', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValueOnce(true).mockReturnValue(false);
    open();
    expect(scene()).not.toBeNull();
    expect(stage()).toBe('playing');
  });

  it('shows the logo without Pip when Pip is turned off', () => {
    setPipEnabled(false);
    open();
    expect(document.querySelector('.opening-pip')).toBeNull();
    expect(document.querySelector('.opening-line')).not.toBeNull();
  });

  it('plans a flight that starts below and ends right of the window', () => {
    const { path, loop } = planFlight(80, 400, 700);
    expect(path).toMatch(/^M24 440 L24 40 A16 16 /);
    expect(path).toMatch(/ 700 -104$/);
    expect(loop).toBeGreaterThan(0.3);
    expect(loop).toBeLessThan(0.7);
  });
});
