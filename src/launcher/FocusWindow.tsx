import { useEffect, useState } from 'react';
import { PipPlane } from '../components/PipPlane';
import { applyAppearance } from '../lib/appearance';
import { deskpilotApi, type SettingsDto, type TimerDto } from '../lib/ipc';
import { applyLanguage, t, useLanguage } from '../lib/i18n';
import { onTauriEvent, SETTINGS_CHANGED_EVENT, TIMERS_CHANGED_EVENT } from '../lib/tauriEnv';
import './FocusWindow.css';

const RADIUS = 118;
const AROUND = 2 * Math.PI * RADIUS;

/** "17:04", or "1:05:00" for long ones. */
export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** The round clock in the corner of the screen while the user focuses. It can be dragged. */
export function FocusWindow() {
  useLanguage();
  const [timers, setTimers] = useState<TimerDto[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const show = (list: TimerDto[]) => setTimers(Array.isArray(list) ? list : []);
    const applySettings = (s: SettingsDto) => {
      applyAppearance(s);
      applyLanguage(s.language);
    };
    deskpilotApi.listTimers().then(show).catch(() => {});
    deskpilotApi.getSettings().then((s) => s && applySettings(s)).catch(() => {});
    const offTimers = onTauriEvent<TimerDto[]>(TIMERS_CHANGED_EVENT, show);
    const offSettings = onTauriEvent<SettingsDto>(SETTINGS_CHANGED_EVENT, applySettings);
    const tick = setInterval(() => setNow(Date.now()), 500);
    return () => {
      offTimers();
      offSettings();
      clearInterval(tick);
    };
  }, []);

  const timer = timers.find((r) => r.kind === 'focus' && !r.rung);
  if (!timer) return null;
  const paused = timer.pausedMs !== null;
  const left = Math.max(0, timer.pausedMs ?? timer.endsAtMs - now);
  const answer = (request: Promise<TimerDto[]>) => void request.then(setTimers, () => {});

  return (
    <main className="focus-window" aria-label={t('Focus')} data-tauri-drag-region>
      <svg className="focus-ring" viewBox="0 0 260 260" aria-hidden="true">
        <circle cx="130" cy="130" r={RADIUS} />
        <circle
          className="focus-ring-left"
          cx="130"
          cy="130"
          r={RADIUS}
          strokeDasharray={AROUND}
          strokeDashoffset={AROUND * (1 - Math.min(1, left / (timer.seconds * 1000)))}
        />
      </svg>
      <div className="focus-pip">
        <PipPlane mood={paused ? 'asleep' : 'calm'} />
      </div>
      <time role="timer">{clockText(left)}</time>
      <p>{timer.label || t('Stay on course')}</p>
      <div className="focus-buttons">
        <button type="button" onClick={() => answer(deskpilotApi.pauseTimer(timer.id, !paused))}>
          {paused ? t('Go on') : t('Pause')}
        </button>
        <button type="button" onClick={() => answer(deskpilotApi.removeTimer(timer.id))}>
          {t('Stop')}
        </button>
      </div>
    </main>
  );
}
