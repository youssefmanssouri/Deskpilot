import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isOpeningEnabled } from '../lib/appearance';
import { usePipEnabled } from './pipRules';
import './OpeningScene.css';

/** Ends the scene even if its animations never run, so it can never cover the app for good. */
const LONGEST_MS = 4000;
/** The flight waits for the font and for the app's first busy moments, but never longer than this. */
const START_WAIT_MS = 900;
/** Windows can show a new window a moment after its page is ready. Later it was opened from the tray. */
const SHOWN_LATE_MS = 10_000;
/** Frames in a row that must come on time before the flight starts. */
const CALM_FRAMES = 4;
const CALM_FRAME_MS = 40;
/** Size of the sidebar logo (.app-brand-icon), which the scene's logo turns into. */
const ICON = 24;
const SKIP_SPEED = 4;

export interface Flight {
  /** Size of the logo the path was made for. */
  icon: number;
  path: string;
  /** Share of the whole path flown when the loop is done. */
  loop: number;
}

/**
 * Pip's flight in pixels from the logo's top left corner. The logo is a climb and a loop, so
 * this draws it: up the left stem, once round the ring, then level and away to the right.
 */
export function planFlight(icon: number, below: number, right: number): Flight {
  const n = (units: number) => Math.round(units * icon) / 100;
  const arc = `A${n(20)} ${n(20)} 0 0 1`;
  const climb = `M${n(30)} ${n(50) + below} L${n(30)} ${n(50)}`;
  const ring = `${arc} ${n(70)} ${n(50)} ${arc} ${n(30)} ${n(50)} ${arc} ${n(50)} ${n(30)}`;
  const exit = `C${n(190)} ${n(30)} ${right * 0.6} ${n(10)} ${right} ${n(-130)}`;
  const flown = below + (2.5 * Math.PI * icon) / 5;
  return { icon, path: `${climb} ${ring} ${exit}`, loop: flown / (flown + Math.hypot(right - n(50), n(160))) };
}

/**
 * Plays unless it is switched off in DeskPilot's Settings. On purpose it doesn't follow "Animation
 * effects" in Windows: many people switch those off for speed and still want to see this one.
 */
export function shouldPlayOpening(): boolean {
  return !document.hidden && isOpeningEnabled();
}

/** Pip and the plane in two flat colours, so they belong to the logo. Facing right. */
function PipSilhouette() {
  return (
    <svg viewBox="0 0 64 40" fill="currentColor">
      <path d="M6 28.5 2.5 13.5Q2.2 12 3.7 12H8q1.4 0 2.2 1.1L19 24 16 30Z" />
      <circle cx="33" cy="14" r="10.5" />
      <path d="M43 13.5 50.5 17Q51.6 17.7 50.4 18.3L42 21Z" />
      <path d="M5 26Q12 22 30 21.5H48Q62 22 62 28.5T46 35.5H30Q11 35 5 26Z" />
      <path className="opening-pip-cut" d="M22.5 13.2H43M24 29H43" />
      <circle className="opening-pip-lens" cx="38" cy="13.4" r="4.6" />
    </svg>
  );
}

/**
 * Shown over the main window when DeskPilot opens. Pip flies the line that becomes the logo, and
 * the logo then moves to its place in the sidebar while the app appears around it. The app is
 * already running underneath: App.css draws the background, OpeningScene.css fades in the rest.
 * Decorative: a click or a key hurries it along, and Settings has a switch for it.
 */
export function OpeningScene() {
  const pip = usePipEnabled();
  const [isPlaying, setIsPlaying] = useState(shouldPlayOpening);
  const [flight, setFlight] = useState<Flight | null>(null);
  const lockup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The window can also appear between the first look above and this one.
    if (!document.hidden) return setIsPlaying(shouldPlayOpening());
    const shown = () => {
      if (document.hidden) return;
      stop();
      setIsPlaying(shouldPlayOpening());
    };
    const stop = () => {
      clearTimeout(tooLate);
      document.removeEventListener('visibilitychange', shown);
    };
    const tooLate = setTimeout(stop, SHOWN_LATE_MS);
    document.addEventListener('visibilitychange', shown);
    return stop;
  }, []);

  useLayoutEffect(() => {
    if (!isPlaying) return;
    const root = document.documentElement;
    root.dataset.opening = 'waiting';
    performance.mark('opening'); // Lets a test see that it played before the test could look.

    // Everything is placed from the real sidebar logo, so the two match when they meet.
    const place = () => {
      const el = lockup.current;
      const icon = document.querySelector('.app-brand-icon')?.getBoundingClientRect();
      if (!el || !icon) return null;
      const x = (window.innerWidth - el.offsetWidth) / 2;
      const y = (window.innerHeight - el.offsetHeight) / 2;
      const vars = { '--x0': x, '--y0': y, '--x1': icon.left, '--y1': icon.top };
      for (const [name, value] of Object.entries(vars)) el.style.setProperty(name, `${value}px`);
      // The narrow sidebar has no name next to the logo.
      el.dataset.markOnly = String(!document.querySelector<HTMLElement>('.app-brand-title')?.offsetWidth);
      return { x, y };
    };

    // Everything is set up and painted while paused, so the first frames of the flight are smooth.
    let isStarted = false;
    const setUp = () => {
      const zoom = Math.min(4, Math.max(2.6, window.innerWidth / 290));
      lockup.current?.style.setProperty('--zoom', String(zoom));
      const at = place();
      if (!at) return setIsPlaying(false);
      setFlight(planFlight(ICON * zoom, window.innerHeight - at.y, window.innerWidth - at.x + 80));
    };
    const start = () => {
      if (isStarted) return;
      isStarted = true;
      root.dataset.opening = 'playing';
    };
    const whenCalm = (last: number, calm: number) => {
      if (isStarted) return;
      if (calm >= CALM_FRAMES) return start();
      requestAnimationFrame((now) => whenCalm(now, now - last < CALM_FRAME_MS ? calm + 1 : 0));
    };
    const fontDone = () => {
      if (isStarted) return;
      setUp();
      whenCalm(0, 0);
    };
    setUp();
    const startWait = setTimeout(start, START_WAIT_MS);
    void document.fonts?.load('700 16px "Manrope Variable"').then(fontDone, fontDone);

    const end = () => setIsPlaying(false);
    const hurry = () => {
      const running = document.getAnimations?.().filter((a) => (a as CSSAnimation).animationName?.startsWith('opening-'));
      if (!running?.length) end();
      running?.forEach((a) => a.updatePlaybackRate(SKIP_SPEED));
    };
    const longest = setTimeout(end, LONGEST_MS);
    window.addEventListener('resize', place);
    window.addEventListener('keydown', hurry);
    window.addEventListener('pointerdown', hurry);
    return () => {
      isStarted = true;
      clearTimeout(startWait);
      clearTimeout(longest);
      window.removeEventListener('resize', place);
      window.removeEventListener('keydown', hurry);
      window.removeEventListener('pointerdown', hurry);
      delete root.dataset.opening;
    };
  }, [isPlaying]);

  if (!isPlaying) return null;
  return (
    <div
      className="opening"
      aria-hidden="true"
      onAnimationEnd={(e) => {
        if (e.animationName === 'opening-end') setIsPlaying(false);
      }}
    >
      <div className="opening-shield" />
      <div
        ref={lockup}
        className="opening-lockup"
        style={{ '--loop': flight?.loop } as CSSProperties}
      >
        {/* The same shapes as the sidebar logo, uncovered along the flight. */}
        <svg className="opening-mark" viewBox="0 0 100 100" fill="currentColor">
          <mask id="opening-drawn" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
            {flight && (
              <g stroke="#fff" fill="none" strokeWidth="14">
                <path
                  className="opening-line"
                  d={flight.path}
                  pathLength={1}
                  transform={`scale(${100 / flight.icon})`}
                  strokeWidth={(14 * flight.icon) / 100}
                />
                <path className="opening-stem" d="M70 50 V4" pathLength={1} />
              </g>
            )}
          </mask>
          <g mask="url(#opening-drawn)">
            <circle cx="50" cy="50" r="20" fill="none" stroke="currentColor" strokeWidth="13" />
            <rect x="63.5" y="6" width="13" height="50" rx="6.5" />
            <rect x="23.5" y="44" width="13" height="50" rx="6.5" />
          </g>
        </svg>
        <span className="opening-name">DeskPilot</span>
        {flight && pip && (
          <div className="opening-pip" style={{ offsetPath: `path("${flight.path}")` }}>
            <PipSilhouette />
          </div>
        )}
      </div>
    </div>
  );
}
