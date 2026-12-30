import { useState } from 'react';
import { deskpilotApi, IpcError, type ShortcutStatusDto } from '../lib/ipc';
import { t, translateMessage } from '../lib/i18n';
import './UpdateCard.css';

/**
 * Shown on Home when the chosen launcher shortcut does not work, usually because another app
 * took it first: which shortcut works now, and a way to keep it or choose another one.
 */
export function ShortcutNotice({
  shortcut,
  onChanged,
  onChoose,
}: {
  shortcut: ShortcutStatusDto;
  onChanged: () => void;
  onChoose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  if (shortcut.registered && !shortcut.replaces) return null;

  const keep = () => {
    setError(null);
    deskpilotApi
      .setLauncherShortcut(shortcut.accelerator)
      .then(onChanged)
      .catch((err) => setError(IpcError.fromResponse(err).message || t('That change could not be saved.')));
  };

  return (
    <section className="update-card" aria-label={t('Quick launcher')}>
      <span className="update-card-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8" />
        </svg>
      </span>
      <div className="update-card-text" role="status">
        <strong>
          {shortcut.replaces
            ? t('Press {0} to open the quick launcher', shortcut.accelerator)
            : t('The quick launcher has no shortcut')}
        </strong>
        <span>
          {shortcut.replaces
            ? t('Another app on this PC is using {0}.', shortcut.replaces)
            : shortcut.message && translateMessage(shortcut.message)}
        </span>
        {error && <span className="update-card-error">{error}</span>}
      </div>
      <div className="update-card-actions">
        <button type="button" className="settings-button" onClick={onChoose}>
          {t('Choose another')}
        </button>
        {shortcut.replaces && (
          <button type="button" className="settings-button primary" onClick={keep}>
            {t('Keep {0}', shortcut.accelerator)}
          </button>
        )}
      </div>
    </section>
  );
}
