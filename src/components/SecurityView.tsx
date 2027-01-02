import { useEffect, useState } from 'react';
import { getLanguage, t, translateMessage } from '../lib/i18n';
import { deskpilotApi, IpcError, type CheckPlaceDto, type FindingDto, type SecurityDto } from '../lib/ipc';
import { loadSecurity, setSecurity, useSecurity } from '../lib/security';
import { Dialog } from './Dialog';
import { PipPlane } from './PipPlane';
import './SettingsView.css';
import './CareViews.css';

const line = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** What kind of harmful file it is, in plain words. */
export function threatKind(threat: string): string {
  const kind = threat.split(':')[0].toLowerCase();
  if (kind.startsWith('trojan') || kind.startsWith('backdoor')) return t('Trojan');
  if (kind.startsWith('virus')) return t('Virus');
  if (kind.startsWith('worm')) return t('Worm');
  if (kind.startsWith('ransom')) return t('Ransomware');
  if (kind.startsWith('spy') || kind.startsWith('pws')) return t('Spyware');
  if (kind.startsWith('pua') || kind.startsWith('adware')) return t('Unwanted app');
  return t('Harmful file');
}

/** Names of the personal folders come from the backend in English. */
function placeName({ kind, name }: CheckPlaceDto): string {
  switch (kind) {
    case 'runningApps':
      return t('Running apps');
    case 'installedApps':
      return t('Installed apps');
    case 'appData':
      return t('Data of your apps');
    case 'windows':
      return 'Windows';
    case 'usb':
      return t('USB drive ({0})', name);
    case 'drive':
      return t('Rest of drive {0}', name);
    case 'folder':
      return t(name);
    case 'chosen':
      return name;
  }
}

function placeState({ state, harmful }: CheckPlaceDto, isRunning: boolean): string {
  switch (state) {
    case 'clean':
      return t('Nothing harmful');
    case 'harmful':
      return harmful === 1 ? t('1 harmful file') : t('{0} harmful files', harmful);
    case 'checking':
      return t('Checking now');
    case 'partly':
      return t('Not everything could be checked');
    case 'waiting':
      return isRunning ? t('Waiting') : t('Not checked');
  }
}

function headline(security: SecurityDto | null): { title: string; text: string } {
  const check = security?.check;
  const count = security?.findings.length ?? 0;
  if (check?.isRunning) {
    const now = check.places.find((p) => p.state === 'checking');
    return {
      title: t('Pre-flight check'),
      text: now
        ? t('Pip is checking: {0}. You can keep using your PC.', placeName(now))
        : t('Pip is getting ready. You can keep using your PC.'),
    };
  }
  if (count > 0) {
    return {
      title: count === 1 ? t('1 harmful file found') : t('{0} harmful files found', count),
      text: count === 1 ? t('Don’t open it. Remove it below.') : t('Don’t open them. Remove them below.'),
    };
  }
  if (check?.error) return { title: t('The check didn’t work'), text: translateMessage(check.error) };
  if (check?.wasStopped) return { title: t('Check stopped'), text: t('Start again whenever you like.') };
  if (check?.places.some((p) => p.state === 'partly')) {
    return { title: t('Nothing harmful found'), text: t('Not everything could be checked.') };
  }
  if (check?.places.some((p) => p.state === 'harmful')) {
    return { title: t('Ready for take-off'), text: t('Everything that was found is dealt with.') };
  }
  if (check) return { title: t('Ready for take-off'), text: t('Nothing harmful was found.') };
  if (security?.lastCheck) {
    const when = new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'medium', timeStyle: 'short' });
    return {
      title: t('Ready for take-off'),
      text: t('Last check: {0}.', when.format(new Date(security.lastCheck.atMs))),
    };
  }
  return { title: t('Ready for a first check?'), text: t('Pip looks at the apps that run, your folders and USB drives.') };
}

/** Checks files for viruses with Microsoft Defender, and removes what the user confirms. */
export function SecurityView() {
  const security = useSecurity();
  const [asked, setAsked] = useState<FindingDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => void loadSecurity(), []);

  const act = async (request: () => Promise<SecurityDto | void>, done?: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await request();
      if (next) setSecurity(next);
      if (done) setMessage(done);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    } finally {
      setBusy(false);
      setAsked(null);
    }
  };

  const check = security?.check ?? null;
  const isRunning = check?.isRunning ?? false;
  const places = check?.places ?? [];
  const finished = places.filter((p) => p.state !== 'waiting' && p.state !== 'checking').length;
  const { title, text } = headline(security);
  // What the last check found is removed, or the user chose to keep it.
  const isDealtWith = (place: CheckPlaceDto) =>
    place.state === 'harmful' && !isRunning && security?.findings.length === 0;

  return (
    <div className="settings-view care-view">
      <section className={`care-hero care-radar-hero ${isRunning ? 'running' : ''}`} aria-labelledby="security-title">
        <div className="care-hero-text">
          <h2 id="security-title" aria-live="polite">
            {title}
          </h2>
          <p>{text}</p>
          {isRunning && (
            <div className="care-steps" aria-hidden="true">
              {places.map((place, i) => (
                <i key={i} className={place.state} />
              ))}
            </div>
          )}
          <div className="care-hero-actions">
            {isRunning ? (
              <>
                <button type="button" className="care-light" onClick={() => void act(() => deskpilotApi.stopCheck())}>
                  {t('Stop')}
                </button>
                <span>{t('{0} of {1} places checked', finished, places.length)}</span>
              </>
            ) : (
              <button
                type="button"
                className="care-light"
                disabled={busy}
                onClick={() => void act(() => deskpilotApi.startCheck('quick'))}
              >
                {t('Quick check')}
              </button>
            )}
          </div>
        </div>
        <div className="care-radar" aria-hidden="true">
          <i />
          <span className="care-pip">
            <PipPlane mood="calm" />
          </span>
        </div>
      </section>

      {security?.findings.map((finding) => (
        <section key={finding.id} className="settings-card care-threat" aria-label={finding.name}>
          <span className="care-threat-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" {...line} strokeWidth="2">
              <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z" />
              <path d="M12 8v4M12 15.500v.1" />
            </svg>
          </span>
          <div className="care-grow">
            <strong>{finding.name}</strong>
            <small title={finding.threat}>
              {finding.isInside
                ? t('{0} inside this file, in {1}. Don’t open it.', threatKind(finding.threat), t(finding.folder))
                : t('{0}, found in {1}. Don’t open it.', threatKind(finding.threat), t(finding.folder))}
            </small>
          </div>
          <div className="settings-inline">
            <button
              type="button"
              className="settings-button"
              disabled={busy}
              onClick={() => void act(() => deskpilotApi.showHarmfulFile(finding.id))}
            >
              {t('Show in folder')}
            </button>
            <button type="button" className="care-red" disabled={busy} onClick={() => setAsked(finding)}>
              {t('Remove')}
            </button>
          </div>
        </section>
      ))}

      {error && (
        <div className="settings-card care-problem">
          <p className="settings-error" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="settings-button"
            onClick={() => void act(() => deskpilotApi.openWindowsSecurity())}
          >
            {t('Open Windows Security')}
          </button>
        </div>
      )}
      {message && (
        <p className="settings-note" role="status">
          {message}
        </p>
      )}

      {places.length > 0 && (
        <section className="settings-card" aria-labelledby="security-places">
          <h2 id="security-places" className="settings-card-title">
            {t('Places')}
          </h2>
          <ul className="care-places">
            {places.map((place, i) => (
              <li key={i} className={isDealtWith(place) ? 'clean' : place.state}>
                <span aria-hidden="true">
                  {place.state === 'clean' || isDealtWith(place) ? (
                    <svg viewBox="0 0 24 24" {...line} strokeWidth="2.6">
                      <path d="m5 12 5 5 9-10" />
                    </svg>
                  ) : place.state === 'harmful' || place.state === 'partly' ? (
                    '!'
                  ) : null}
                </span>
                <div>
                  <strong title={placeName(place)}>{placeName(place)}</strong>
                  <small>{isDealtWith(place) ? t('Dealt with') : placeState(place, isRunning)}</small>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="settings-card" aria-labelledby="security-more">
        <h2 id="security-more" className="settings-card-title">
          {t('Check something else')}
        </h2>
        <div className="care-buttons">
          {(
            [
              [t('Whole PC'), () => deskpilotApi.startCheck('whole')],
              [t('Choose files'), () => deskpilotApi.checkChosen(false)],
              [t('Choose a folder'), () => deskpilotApi.checkChosen(true)],
            ] as const
          ).map(([label, request]) => (
            <button
              key={label}
              type="button"
              className="settings-button"
              disabled={busy || isRunning}
              onClick={() => void act(request)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="settings-muted">
          {t('The check is done by Microsoft Defender, the antivirus of Windows. Checking the whole PC can take an hour or more.')}{' '}
          {security?.isLiveProtectionOn === true && t('Live protection is on.')}
          {security?.isLiveProtectionOn === false && t('Live protection is off or out of date. Open Windows Security to fix it.')}
        </p>
        {security?.isLiveProtectionOn === false && (
          <div className="care-buttons">
            <button
              type="button"
              className="settings-button"
              onClick={() => void act(() => deskpilotApi.openWindowsSecurity())}
            >
              {t('Open Windows Security')}
            </button>
          </div>
        )}
      </section>

      {asked && (
        <Dialog title={t('Remove {0}?', asked.name)} onClose={() => setAsked(null)}>
          <p>
            {asked.isInside
              ? t('Microsoft Defender puts the file in quarantine. If it can’t, you can remove it in Windows Security.')
              : t('Microsoft Defender puts the file in quarantine. If it can’t, DeskPilot deletes the file for good.')}
          </p>
          <div className="care-dialog-buttons">
            <button
              type="button"
              className="care-link"
              disabled={busy}
              onClick={() => void act(() => deskpilotApi.ignoreHarmfulFile(asked.id))}
            >
              {t('This file is fine')}
            </button>
            <button type="button" className="settings-button" onClick={() => setAsked(null)}>
              {t('Cancel')}
            </button>
            <button
              type="button"
              className="care-red"
              disabled={busy}
              onClick={() =>
                void act(() => deskpilotApi.removeHarmfulFile(asked.id, true), t('{0} is removed.', asked.name))
              }
            >
              {busy ? t('Removing…') : t('Remove')}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
