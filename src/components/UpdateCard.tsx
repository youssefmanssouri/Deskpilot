import { deskpilotApi } from '../lib/ipc';
import { localizeQuantity, t, translateMessage } from '../lib/i18n';
import {
  cancelUpdate,
  dismissUpdated,
  installUpdate,
  remindLater,
  useUpdates,
  type UpdatesState,
} from '../lib/updates';
import './UpdateCard.css';

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/** "4.8 MB", in the interface language. */
export const updateSize = (bytes: number) => localizeQuantity(`${megabytes(bytes)} MB`);

export function openReleasePage(version: string): void {
  deskpilotApi.openReleasePage(version).catch(() => {});
}

/** The button that starts the update, or opens the download page for a standalone copy. */
export function UpdateButton({ available }: { available: NonNullable<UpdatesState['available']> }) {
  return (
    <button
      type="button"
      className="settings-button primary"
      onClick={() => (available.canInstall ? void installUpdate() : openReleasePage(available.version))}
    >
      {available.canInstall ? t('Update now') : t('Open download page')}
    </button>
  );
}

/**
 * Update message: a newer version is ready, its download progress, or "you now have it".
 * Shown on Home, and on every view while an update is running.
 */
export function UpdateCard({ onHome }: { onHome: boolean }) {
  const { available, installed, phase, receivedBytes, error, laterUntil, justUpdated } = useUpdates();
  const running = phase === 'downloading' || phase === 'installing';

  if (available && running) {
    const percent = Math.min(100, Math.round((receivedBytes / available.sizeBytes) * 100));
    const installing = phase === 'installing';
    return (
      <section className="update-card" aria-label={t('Update')}>
        <Icon />
        <div className="update-card-text">
          <strong role="status">
            {installing
              ? t('Installing DeskPilot {0}…', available.version)
              : t('Downloading DeskPilot {0}…', available.version)}
          </strong>
          <span>
            {installing
              ? t('DeskPilot closes, Windows asks for permission, then DeskPilot opens again.')
              : t(
                  '{0} of {1}. You can keep using DeskPilot.',
                  localizeQuantity(megabytes(receivedBytes)),
                  updateSize(available.sizeBytes)
                )}
          </span>
          <div
            className="update-card-bar"
            role="progressbar"
            aria-label={t('Download progress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>
        {!installing && (
          <div className="update-card-actions">
            <button type="button" className="settings-button" onClick={cancelUpdate}>
              {t('Cancel')}
            </button>
          </div>
        )}
      </section>
    );
  }

  if (!onHome) return null;

  if (available && laterUntil <= Date.now()) {
    return (
      <section className="update-card" aria-label={t('Update')}>
        <Icon />
        <div className="update-card-text">
          <strong>{t('DeskPilot {0} is ready', available.version)}</strong>
          {error ? (
            <span className="update-card-error" role="alert">
              {translateMessage(error)}
            </span>
          ) : (
            <span>
              {available.canInstall
                ? t('You have {0}. Small download, {1}.', installed ?? '', updateSize(available.sizeBytes))
                : t('You have {0}. This copy can’t update itself.', installed ?? '')}
            </span>
          )}
        </div>
        <div className="update-card-actions">
          <button type="button" className="settings-button" onClick={() => openReleasePage(available.version)}>
            {t('What’s new')}
          </button>
          <button type="button" className="settings-button" onClick={remindLater}>
            {t('Later')}
          </button>
          <UpdateButton available={available} />
        </div>
      </section>
    );
  }

  if (justUpdated && installed) {
    return (
      <section className="update-card" aria-label={t('Update')}>
        <Icon done />
        <div className="update-card-text">
          <strong>{t('DeskPilot is now {0}', installed)}</strong>
          <span>{t('Your settings, pinned apps and flights are all still here.')}</span>
        </div>
        <div className="update-card-actions">
          <button type="button" className="settings-button" onClick={() => openReleasePage(installed)}>
            {t('What’s new')}
          </button>
          <button type="button" className="settings-button primary" onClick={dismissUpdated}>
            {t('Got it')}
          </button>
        </div>
      </section>
    );
  }

  return null;
}

function Icon({ done = false }: { done?: boolean }) {
  return (
    <span className="update-card-icon" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={done ? 'M5 13l5 5L19 7' : 'M12 4v11M7 11l5 5 5-5M5 20h14'} />
      </svg>
    </span>
  );
}
