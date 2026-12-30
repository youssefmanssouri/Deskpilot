import { useEffect, useState } from 'react';
import { PipPlane } from '../components/CoPilot';
import { applyAppearance } from '../lib/appearance';
import { deskpilotApi, IpcError, type SettingsDto, type TimerDto } from '../lib/ipc';
import { applyLanguage, t, translateMessage, useLanguage } from '../lib/i18n';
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

  return (
    <main className="timer-window" role="alertdialog" aria-labelledby="timer-title" aria-describedby="timer-detail">
      <div className="timer-window-pip">
        <PipPlane mood="calm" />
      </div>
      <div className="timer-window-text">
        <span>{rung.length > 1 ? t('DeskPilot timer, 1 of {0}', rung.length) : t('DeskPilot timer')}</span>
        <h1 id="timer-title">{label ? t('{0} is ready to land!', label) : t('Time to land!')}</h1>
        <p id="timer-detail">{error ? translateMessage(error) : t('Your {0} are up.', formatDuration(timer.seconds))}</p>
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
