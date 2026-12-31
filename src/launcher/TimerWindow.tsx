import { useEffect, useState } from 'react';
import { PipPlane } from '../components/PipPlane';
import { applyAppearance } from '../lib/appearance';
import { deskpilotApi, IpcError, type SettingsDto, type TimerDto } from '../lib/ipc';
import { applyLanguage, formatLocale, t, translateMessage, useLanguage } from '../lib/i18n';
import { onTauriEvent, SETTINGS_CHANGED_EVENT, TIMERS_CHANGED_EVENT } from '../lib/tauriEnv';
import { formatDuration } from './timers';
import './TimerWindow.css';

const MORE_SECONDS = 5 * 60;

/** The small window in the corner of the screen that says a timer is over. */
export function TimerWindow() {
  useLanguage();
  const [timers, setTimers] = useState<TimerDto[]>([]);
  const [error, setError] = useState<string | null>(null);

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
    return () => {
      offTimers();
      offSettings();
    };
  }, []);

  const rung = timers.filter((timer) => timer.rung);
  const timer = rung[0];
  if (!timer) return null;

  /** The window closes by itself when no timer is left to answer. */
  const answer = async (request: Promise<TimerDto[]>) => {
    try {
      setTimers(await request);
      setError(null);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    }
  };
  const label = timer.label.charAt(0).toUpperCase() + timer.label.slice(1);

  const source = { timer: t('DeskPilot timer'), focus: t('Focus'), reminder: t('DeskPilot reminder') }[timer.kind];
  const title = {
    timer: label ? t('{0} is ready to land!', label) : t('Time to land!'),
    focus: t('You’ve landed. Well flown!'),
    reminder: label,
  }[timer.kind];
  const detail = {
    timer: t('Your {0} are up.', formatDuration(timer.seconds)),
    focus: t('That was {0} of focus. Time for a break.', formatDuration(timer.seconds)),
    reminder: new Intl.DateTimeFormat(formatLocale(), { timeStyle: 'short' }).format(timer.endsAtMs),
  }[timer.kind];

  return (
    <main className="timer-window" role="alertdialog" aria-labelledby="timer-title" aria-describedby="timer-detail">
      <div className="timer-window-pip">
        <PipPlane mood="calm" />
      </div>
      <div className="timer-window-text">
        <span>
          {source}
          {rung.length > 1 && ` (1/${rung.length})`}
        </span>
        <h1 id="timer-title">{title}</h1>
        <p id="timer-detail">{error ? translateMessage(error) : detail}</p>
        <div className="timer-window-buttons">
          <button type="button" className="primary" onClick={() => void answer(deskpilotApi.removeTimer(timer.id))}>
            {t('Done')}
          </button>
          <button type="button" onClick={() => void answer(deskpilotApi.extendTimer(timer.id, MORE_SECONDS))}>
            {t('5 more minutes')}
          </button>
        </div>
      </div>
    </main>
  );
}
