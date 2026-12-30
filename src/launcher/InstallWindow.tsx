import { useEffect, useState } from 'react';
import { PipPlane } from '../components/PipPlane';
import { applyAppearance } from '../lib/appearance';
import { applyLanguage, t, translateMessage, useLanguage } from '../lib/i18n';
import { deskpilotApi, type InstallJobDto, type SettingsDto } from '../lib/ipc';
import { INSTALL_CHANGED_EVENT, onTauriEvent, SETTINGS_CHANGED_EVENT } from '../lib/tauriEnv';
import './TimerWindow.css';

function textOf(job: InstallJobDto): { title: string; detail: string } {
  const { name, isUpdate, total, failed, percent } = job;
  if (!job.isDone) {
    return {
      title: isUpdate ? t('Updating {0}', name) : t('Installing {0}', name),
      detail: percent === null ? t('Pip is getting it ready. Windows may ask for permission.') : t('Pip is carrying it over. {0}%', percent),
    };
  }
  if (failed.length) {
    return {
      title: t('{0} didn’t make it', failed.join(', ')),
      detail: job.message ? translateMessage(job.message) : '',
    };
  }
  return {
    title: total > 1 ? t('{0} apps are up to date', total) : isUpdate ? t('{0} is up to date', name) : t('{0} has landed', name),
    detail: isUpdate ? t('Everything is ready to use.') : t('You can open it from the launcher.'),
  };
}

/** The small window in the corner of the screen while winget installs apps. */
export function InstallWindow() {
  useLanguage();
  const [job, setJob] = useState<InstallJobDto | null>(null);

  useEffect(() => {
    const applySettings = (s: SettingsDto) => {
      applyAppearance(s);
      applyLanguage(s.language);
    };
    deskpilotApi.getInstallJob().then(setJob).catch(() => {});
    deskpilotApi.getSettings().then((s) => s && applySettings(s)).catch(() => {});
    const offJob = onTauriEvent<InstallJobDto>(INSTALL_CHANGED_EVENT, setJob);
    const offSettings = onTauriEvent<SettingsDto>(SETTINGS_CHANGED_EVENT, applySettings);
    return () => {
      offJob();
      offSettings();
    };
  }, []);

  if (!job) return null;
  const { title, detail } = textOf(job);
  return (
    <main className="timer-window" role="status" aria-labelledby="install-title">
      <div className="timer-window-pip">
        <PipPlane mood={job.failed.length ? 'heavy' : 'calm'} />
      </div>
      <div className="timer-window-text">
        <span>
          {t('DeskPilot with winget')}
          {job.total > 1 && !job.isDone && ` (${job.index}/${job.total})`}
        </span>
        <h1 id="install-title">{title}</h1>
        {!job.isDone && <progress max={100} value={job.percent ?? undefined} aria-label={title} />}
        <p>{detail}</p>
        <div className="timer-window-buttons">
          <button type="button" className={job.isDone ? 'primary' : ''} onClick={() => void deskpilotApi.closeInstallWindow().catch(() => {})}>
            {job.isDone ? t('Done') : t('Hide')}
          </button>
        </div>
      </div>
    </main>
  );
}
