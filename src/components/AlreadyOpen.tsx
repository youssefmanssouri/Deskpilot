import { useState } from 'react';
import { deskpilotApi, IpcError, type ApplicationDto, type OpenWindowDto } from '../lib/ipc';
import { t } from '../lib/i18n';
import { setWhenOpen } from '../lib/openApps';
import { AppIcon } from './AppIcon';
import { Dialog } from './Dialog';
import './AlreadyOpen.css';

export const openLabel = (count: number): string => (count === 1 ? t('Open now') : t('{0} windows open', count));

interface AlreadyOpenDialogProps {
  application: ApplicationDto;
  windows: OpenWindowDto[];
  onSwitch: () => void;
  onOpenAgain: () => void;
  onClose: () => void;
}

/** Asked when the user opens an app that already has a window. */
export function AlreadyOpenDialog({ application, windows, onSwitch, onOpenAgain, onClose }: AlreadyOpenDialogProps) {
  const [always, setAlways] = useState(false);
  return (
    <Dialog title={t('{0} is already open', application.displayName)} onClose={onClose} className="already-open">
      <div className="already-open-app">
        <AppIcon applicationId={application.id} displayName={application.displayName} className="app-inspector-icon-wrapper" />
        <p>{windows.length === 1 ? windows[0].title : t('{0} windows open', windows.length)}</p>
      </div>
      <div className="already-open-actions">
        <button
          type="button"
          className="settings-button primary"
          data-first
          onClick={() => {
            if (always) setWhenOpen('switch');
            onSwitch();
          }}
        >
          {t('Switch to it')}
        </button>
        <button type="button" className="settings-button" disabled={always} onClick={onOpenAgain}>
          {t('Open another window')}
        </button>
      </div>
      <label className="already-open-always">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        {t('Don’t ask again, always switch to it')}
      </label>
    </Dialog>
  );
}

/** The windows an app has open, each with a button that shows it. */
export function OpenWindowList({ windows }: { windows: OpenWindowDto[] }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="open-windows" aria-label={t('Open windows')}>
      <h4>{t('Open windows')}</h4>
      <ul>
        {windows.map((window) => (
          <li key={window.id}>
            <span title={window.title}>{window.title}</span>
            <button
              type="button"
              aria-label={t('Show {0}', window.title)}
              onClick={() => {
                setError(null);
                deskpilotApi.switchToWindow(window.id).catch((err) => setError(IpcError.fromResponse(err).message));
              }}
            >
              {t('Show')}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="home-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
