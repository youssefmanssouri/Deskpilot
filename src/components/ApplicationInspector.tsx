import { useId, useState } from 'react';
import { deskpilotApi, IpcError, type AppPreferenceDto, type ApplicationDto, type OpenWindowDto } from '../lib/ipc';
import { LaunchButton, type LaunchStatus } from './LaunchButton';
import { AppIcon } from './AppIcon';
import { openLabel, OpenWindowList } from './AlreadyOpen';
import { getAvailabilityBadgeClass, getAvailabilityLabel } from './ApplicationCard';
import { canLaunch, canRunAsAdmin } from './launchPolicy';
import type { PreferenceEdit } from './useAppPreferences';
import { describeLaunchError } from './launchErrorDescription';
import { AppNumbers, UninstallButton, UpdateAppButton } from './AppFactsCards';
import type { AppFacts } from './useAppFacts';
import './ApplicationInspector.css';
import { t } from '../lib/i18n';

export interface ApplicationInspectorProps {
  application: ApplicationDto | null;
  launchStatus?: LaunchStatus;
  launchedPid?: number | null;
  launchErrorMessage?: string | null;
  launchErrorCode?: string | null;
  onLaunchRequest?: () => void;
  onLaunchSuccess?: (applicationId: string, processId: number) => void;
  onLaunchError?: (applicationId: string, error: IpcError) => void;
  /** The user's choices for this app, if any. */
  preference?: AppPreferenceDto;
  /** Saves a choice; resolves to whether it was saved. The section is hidden without it. */
  onEditPreference?: (edit: PreferenceEdit) => Promise<boolean>;
  preferenceError?: string | null;
  isSavingPreference?: boolean;
  /** Size, screen time, updates and uninstalling. These parts are hidden without it. */
  facts?: AppFacts;
  /** Its windows, when it is open now. */
  openWindows?: OpenWindowDto[];
  onSwitch?: () => void;
  className?: string;
}

/** Search alias editor. Keyed by app, so a draft never carries over to another one. */
function AliasForm({
  alias,
  disabled,
  onSave,
}: {
  alias: string;
  disabled: boolean;
  onSave: (alias: string | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(alias);
  const id = useId();
  const trimmed = draft.trim();
  return (
    <form
      className="app-inspector-alias"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(trimmed || null).then((saved) => saved && setDraft(trimmed.toLowerCase()));
      }}
    >
      <label htmlFor={id}>{t('Search alias')}</label>
      <input
        id={id}
        type="text"
        value={draft}
        maxLength={20}
        placeholder={t('e.g. ps')}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="settings-button" disabled={disabled || trimmed === alias}>
        {t('Save alias')}
      </button>
    </form>
  );
}

/** Starts the app as administrator. Keyed by app, so an error never carries over. */
function RunAsAdminButton({ application }: { application: ApplicationDto }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="settings-button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await deskpilotApi.runApplicationAsAdmin(application.id);
          } catch (err) {
            setError(IpcError.fromResponse(err).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? t('Waiting for Windows…') : t('Run as administrator')}
      </button>
      {error && (
        <p className="home-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * ApplicationInspector renders detailed metadata and primary actions for a selected application.
 *
 * Conforms strictly to DeskPilot least-privilege security invariants:
 * - Operates purely on audited, high-level DTO metadata (`displayName`, `publisher`, `version`, `sources`, `availability`).
 * - Strictly excludes filesystem paths, registry subkeys, command-line arguments, or working directories.
 * - Delegates launching to the secure IPC boundary via `<LaunchButton />`.
 */
export function ApplicationInspector({
  application,
  launchStatus,
  launchedPid,
  launchErrorMessage,
  launchErrorCode,
  onLaunchRequest,
  onLaunchSuccess,
  onLaunchError,
  preference,
  onEditPreference,
  preferenceError,
  isSavingPreference = false,
  facts,
  openWindows,
  onSwitch,
  className = '',
}: ApplicationInspectorProps) {
  if (!application) {
    return (
      <aside
        className={`app-inspector ${className}`.trim()}
        aria-label={t('Details')}
        data-testid="application-inspector-empty"
      >
        <div className="app-inspector-header">
          <h3 className="app-inspector-title">{t('Details')}</h3>
        </div>
        <div className="app-inspector-body">
          <div className="app-inspector-empty">
            <svg
              className="app-inspector-empty-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
            <h4 className="app-inspector-empty-title">{t('No app selected')}</h4>
            <p className="app-inspector-empty-text">
              {t('Select an app on the left to see its details and open it.')}
            </p>
          </div>
        </div>
      </aside>
    );
  }

  const isLaunchDisabled = !canLaunch(application);
  const badgeClass = getAvailabilityBadgeClass(application.availability);
  const details = facts?.details.get(application.id);
  const update = facts?.updates.get(application.id);
  const launchError = launchStatus === 'failed' ? describeLaunchError(launchErrorCode) : null;

  return (
    <aside
      className={`app-inspector ${className}`.trim()}
      aria-label={t('Details for {0}', application.displayName)}
      data-testid="application-inspector"
    >
      <div className="app-inspector-header">
        <h3 className="app-inspector-title">{t('Details')}</h3>
        <span className={`badge ${badgeClass}`} role="status">
          {openWindows ? openLabel(openWindows.length) : getAvailabilityLabel(application.availability)}
        </span>
      </div>

      <div className="app-inspector-body">
        {/* App Hero */}
        <div className="app-inspector-hero">
          <AppIcon
            applicationId={application.id}
            displayName={application.displayName}
            className="app-inspector-icon-wrapper"
          />
          <div className="app-inspector-hero-info">
            <h4 className="app-inspector-app-name">{application.displayName}</h4>
            <span className="app-inspector-publisher">
              {application.publisher ?? t('Unknown Publisher')}
            </span>
          </div>
        </div>

        {/* Primary action: Open, with the inline launch error under it */}
        <div className="app-inspector-actions">
          {openWindows && (
            <button type="button" className="launch-button idle" onClick={onSwitch}>
              {t('Switch to {0}', application.displayName)}
            </button>
          )}
          <LaunchButton
            applicationId={application.id}
            label={openWindows ? t('Open another window') : undefined}
            className={openWindows ? 'launch-button--again' : undefined}
            disabled={isLaunchDisabled}
            status={launchStatus}
            launchedPid={launchedPid}
            errorMessage={launchErrorMessage}
            ariaLabel={openWindows ? t('Open another window of {0}', application.displayName) : t('Open {0}', application.displayName)}
            onLaunch={onLaunchRequest}
            onSuccess={(pid) => onLaunchSuccess?.(application.id, pid)}
            onError={(err) => onLaunchError?.(application.id, err)}
          />
          {launchError && (
            <div
              className="app-inspector-launch-error"
              role="alert"
              data-testid="launch-error-panel"
            >
              <p className="app-inspector-launch-error-title">{launchError.title}</p>
              {launchErrorMessage && (
                <p className="app-inspector-launch-error-detail">{launchErrorMessage}</p>
              )}
              <p className="app-inspector-launch-error-hint">{launchError.hint}</p>
              <button
                type="button"
                className="retry-button"
                onClick={() => onLaunchRequest?.()}
                aria-label={t('Try opening {0} again', application.displayName)}
              >
                {t('Try again')}
              </button>
            </div>
          )}
          {facts && update && (
            <UpdateAppButton
              key={`update-${application.id}`}
              update={update}
              isUpdating={facts.updatingId === update.id}
              isBusy={facts.updatingId !== null}
              onUpdate={facts.startUpdate}
            />
          )}
          {canRunAsAdmin(application) && <RunAsAdminButton key={application.id} application={application} />}
          {facts && details && details.removal !== 'none' && (
            <UninstallButton
              key={`uninstall-${application.id}`}
              application={application}
              details={details}
              isOpen={facts.uninstallingId === application.id}
              onUninstall={facts.startUninstall}
            />
          )}
          <p className="app-inspector-shortcut-hint">
            {!isLaunchDisabled ? (
              <>
                {t('Press')}{' '}<kbd>{t('Enter')}</kbd>{' '}{t('to open the selected app')}
              </>
            ) : application.availability === 'MissingTarget' ? (
              t('This app can\'t be opened because its program file is missing.')
            ) : (
              t('Windows lists this entry, but DeskPilot found no program to open for it. That is normal for drivers, runtimes and updates.')
            )}
          </p>
        </div>

        {openWindows && <OpenWindowList key={`open-${application.id}`} windows={openWindows} />}

        {facts && (
          <AppNumbers
            sizeBytes={details?.sizeBytes ?? null}
            week={facts.screenTime && (facts.screenTime.get(application.id) ?? new Array<number>(7).fill(0))}
          />
        )}

        {onEditPreference && (
          <div className="app-inspector-preferences" role="group" aria-label={t('Your choices')}>
            <div className="app-inspector-preference-buttons">
              {(!isLaunchDisabled || preference?.pinned) && (
                <button
                  type="button"
                  className="settings-button"
                  disabled={isSavingPreference}
                  onClick={() => void onEditPreference({ kind: 'pinned', value: !preference?.pinned })}
                >
                  {preference?.pinned ? t('Unpin') : t('Pin to Home')}
                </button>
              )}
              <button
                type="button"
                className="settings-button"
                disabled={isSavingPreference}
                onClick={() => void onEditPreference({ kind: 'hidden', value: !preference?.hidden })}
              >
                {preference?.hidden ? t('Show again') : t('Hide')}
              </button>
            </div>
            {(!isLaunchDisabled || preference?.alias) && (
              <AliasForm
                key={application.id}
                alias={preference?.alias ?? ''}
                disabled={isSavingPreference}
                onSave={(value) => onEditPreference({ kind: 'alias', value })}
              />
            )}
            {preferenceError && (
              <p className="home-error" role="alert">
                {preferenceError}
              </p>
            )}
          </div>
        )}

        {/* Metadata Ledger */}
        <div className="app-inspector-ledger" role="region" aria-label={t('Metadata Details')}>
          <div className="app-inspector-ledger-row">
            <span className="app-inspector-ledger-key">{t('Publisher:')}</span>
            <span className="app-inspector-ledger-value">
              {application.publisher ?? t('Unknown Publisher')}
            </span>
          </div>

          <div className="app-inspector-ledger-row">
            <span className="app-inspector-ledger-key">{t('Version:')}</span>
            <span className="app-inspector-ledger-value">
              {application.version ? `v${application.version}` : t('Unspecified')}
            </span>
          </div>

          <div className="app-inspector-ledger-row">
            <span className="app-inspector-ledger-key">{t('Status:')}</span>
            <span className="app-inspector-ledger-value">
              {application.isInstalled ? t('Installed Application') : t('Unregistered')}
            </span>
          </div>

          <div className="app-inspector-ledger-row">
            <span className="app-inspector-ledger-key">{t('Availability:')}</span>
            <span className="app-inspector-ledger-value">
              {getAvailabilityLabel(application.availability)}
            </span>
          </div>

        </div>

        {/* Provenance: where the app was found, plus its internal id. Collapsed by default. */}
        <details className="app-inspector-provenance">
          <summary>{t('Where DeskPilot found it')}</summary>
          {application.sources && application.sources.length > 0 && (
            <div className="app-inspector-sources-tags" aria-label={t('Discovery Sources')}>
              {application.sources.map((src, idx) => (
                <span key={idx} className="app-inspector-source-pill">
                  {src}
                </span>
              ))}
            </div>
          )}
          <span className="app-inspector-id-pill" title={application.id}>
            {t('ID: {0}', application.id)}
          </span>
        </details>


      </div>
    </aside>
  );
}
