import { useState } from 'react';
import { t, translateMessage } from '../lib/i18n';
import { IpcError, type AppDetailsDto, type AppUpdateDto, type ApplicationDto } from '../lib/ipc';
import { Dialog } from './Dialog';
import { usePipEnabled } from './pipRules';
import { formatScreenTime, pipOnScreenTime, weekDayNames } from './screenTime';
import { formatBytes } from './SystemMonitor';
import './AppFactsCards.css';

/** Starts an update with winget. Its own small window shows how far it is. */
export function UpdateAppButton({
  update,
  isUpdating,
  isBusy,
  onUpdate,
}: {
  update: AppUpdateDto;
  isUpdating: boolean;
  /** Another app is being updated. */
  isBusy: boolean;
  onUpdate: (update: AppUpdateDto) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="app-update-button"
        aria-label={t('Update {0} to {1}', update.name, update.version)}
        disabled={isUpdating || isBusy}
        onClick={() => {
          setError(null);
          onUpdate(update).catch((err) => setError(IpcError.fromResponse(err).message));
        }}
      >
        {isUpdating ? t('Updating…') : t('Update to {0}', update.version)}
      </button>
      {error && (
        <p className="home-error" role="alert">
          {translateMessage(error)}
        </p>
      )}
    </>
  );
}

/** "Uninstall", the question before it, and what happens after it. */
export function UninstallButton({
  application,
  details,
  isOpen,
  onUninstall,
}: {
  application: ApplicationDto;
  details: AppDetailsDto;
  /** The uninstaller of this app is open. */
  isOpen: boolean;
  onUninstall: (application: ApplicationDto) => Promise<void>;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isInWindows, setIsInWindows] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = application.displayName;
  const inWindows = details.removal === 'windowsSettings';

  const confirm = async () => {
    setIsBusy(true);
    setError(null);
    try {
      await onUninstall(application);
      setIsInWindows(inWindows);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    } finally {
      setIsBusy(false);
      setIsAsking(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="app-uninstall-button"
        aria-label={t('Uninstall {0}', name)}
        disabled={isOpen || isBusy}
        onClick={() => setIsAsking(true)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </svg>
        {t('Uninstall')}
      </button>
      {(isOpen || isInWindows) && (
        <p className="app-facts-note" role="status">
          {isOpen
            ? t('{0}’s uninstaller is open. The list updates when it finishes.', name)
            : t('Find {0} in the Windows list and choose Uninstall. The list here updates when you come back.', name)}
        </p>
      )}
      {error && (
        <p className="home-error" role="alert">
          {translateMessage(error)}
        </p>
      )}
      {isAsking && (
        <Dialog title={t('Uninstall {0}?', name)} onClose={() => setIsAsking(false)} className="app-uninstall-dialog">
          <p className="settings-muted">
            {details.sizeBytes !== null && `${t('This frees about {0}.', formatBytes(details.sizeBytes))} `}
            {inWindows
              ? t('DeskPilot opens the list of installed apps in Windows, where you can uninstall {0}.', name)
              : t('DeskPilot opens {0}’s own uninstaller. Follow its steps to finish.', name)}
          </p>
          <div className="app-uninstall-choices">
            <button type="button" className="settings-button" disabled={isBusy} onClick={() => setIsAsking(false)}>
              {t('Cancel')}
            </button>
            <button type="button" className="settings-button danger" disabled={isBusy} onClick={() => void confirm()}>
              {inWindows ? t('Open the Windows list') : t('Uninstall')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Size and screen time of one app. */
export function AppNumbers({ sizeBytes, week }: { sizeBytes: number | null; week: number[] | null }) {
  const showPip = usePipEnabled();
  const total = week?.reduce((sum, seconds) => sum + seconds, 0) ?? 0;
  const most = Math.max(1, ...(week ?? []));
  const days = weekDayNames();
  return (
    <div className="app-numbers">
      <div className="app-number">
        <b>{sizeBytes === null ? '–' : formatBytes(sizeBytes)}</b>
        <span>{t('On this PC')}</span>
      </div>
      {week && (
        <>
          <div className="app-number">
            <b>{formatScreenTime(week[week.length - 1])}</b>
            <span>{t('Screen time today')}</span>
          </div>
          <div className="app-week">
            <p className="app-week-title">
              <span>{t('Screen time, last 7 days')}</span>
              <b>{formatScreenTime(total)}</b>
            </p>
            <ul className="app-week-days">
              {week.map((seconds, i) => (
                <li key={i} title={formatScreenTime(seconds)}>
                  <i style={{ height: `${(seconds / most) * 100}%` }} aria-hidden="true" />
                  <span>{days[i]}</span>
                  <span className="visually-hidden">{formatScreenTime(seconds)}</span>
                </li>
              ))}
            </ul>
            {total === 0 ? (
              <p className="app-facts-note">{t('Nothing counted yet. DeskPilot counts while it runs, also in the tray.')}</p>
            ) : (
              showPip && <p className="app-facts-note">{t('Pip: “{0}”', pipOnScreenTime(total))}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
