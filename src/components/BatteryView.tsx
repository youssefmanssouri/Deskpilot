import { useCallback, useEffect, useState } from 'react';
import { localizeQuantity, t } from '../lib/i18n';
import { deskpilotApi, IpcError, type AppBatteryUseDto, type BatteryUseDto } from '../lib/ipc';
import { AppIcon } from './AppIcon';
import { PipPlane } from './PipPlane';
import { formatScreenTime } from './screenTime';
import './SettingsView.css';
import './CareViews.css';

const REFRESH_MS = 30_000;
const SHOWN = 8;
type Period = 'today' | 'week';

export interface RankedApp extends AppBatteryUseDto {
  /** Part of everything that was used, in percent. */
  share: number;
  /** Percent of a full battery. */
  charge: number;
}

/** Apps by what they used, most first. Windows and the rest is always last. */
export function rankApps(apps: AppBatteryUseDto[], period: Period): RankedApp[] {
  const usedBy = (app: AppBatteryUseDto) =>
    period === 'today' ? (app.used[6] ?? 0) : app.used.reduce((sum, n) => sum + n, 0);
  const total = apps.reduce((sum, app) => sum + usedBy(app), 0);
  return apps
    .filter((app) => usedBy(app) > 0)
    .map((app) => ({ ...app, share: (usedBy(app) / total) * 100, charge: usedBy(app) / 100 }))
    .sort((a, b) => Number(!a.applicationId) - Number(!b.applicationId) || b.share - a.share);
}

const percent = (value: number) => (value < 1 ? t('<1%') : localizeQuantity(`${Math.round(value)}%`));

/** Which apps use the battery the most, and closing the thirstiest one. */
export function BatteryView() {
  const [use, setUse] = useState<BatteryUseDto | null>(null);
  const [inFront, setInFront] = useState<Map<string, number[]> | null>(null);
  const [period, setPeriod] = useState<Period>('today');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await deskpilotApi.getBatteryUse();
      if (Array.isArray(next?.apps)) setUse(next);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    }
    try {
      const time = await deskpilotApi.getScreenTime();
      setInFront(time?.isEnabled ? new Map(time.apps.map((a) => [a.applicationId, a.seconds])) : null);
    } catch {
      setInFront(null);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!use) return <div className="settings-view care-view">{error && <p className="settings-error" role="alert">{error}</p>}</div>;

  const ranked = rankApps(use.apps, period);
  const today = rankApps(use.apps, 'today').filter((a) => a.applicationId);
  const thirstiest = today[0];
  const { battery } = use;
  const apps = ranked.filter((a) => a.applicationId).slice(0, SHOWN);
  const rest = ranked.filter((a) => !apps.includes(a));
  const restShare = rest.reduce((sum, a) => sum + a.share, 0);
  const restCharge = rest.reduce((sum, a) => sum + a.charge, 0);
  const widest = Math.max(...apps.map((a) => a.share), restShare, 1);

  const timeInFront = (app: RankedApp) => {
    if (!inFront || !app.applicationId) return null;
    const days = inFront.get(app.applicationId) ?? [];
    const seconds = period === 'today' ? (days[6] ?? 0) : days.reduce((sum, n) => sum + n, 0);
    return seconds < 60 ? t('Only in the background') : t('{0} in front', formatScreenTime(seconds));
  };

  const close = async (app: RankedApp) => {
    setError(null);
    setMessage(null);
    try {
      await deskpilotApi.closeApplication(app.applicationId!);
      setMessage(t('{0} was asked to close. If something isn’t saved, it asks you first.', app.name!));
      setTimeout(() => void load(), 2000);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    }
  };

  return (
    <div className="settings-view care-view">
      <section className="care-hero care-fuel-hero" aria-labelledby="battery-title">
        <div className="care-hero-text">
          <h2 id="battery-title">
            {!battery
              ? t('This PC has no battery')
              : battery.pluggedIn
                ? t('{0}, plugged in', percent(battery.percent))
                : battery.minutesLeft
                  ? t('{0}, about {1} left', percent(battery.percent), formatScreenTime(battery.minutesLeft * 60))
                  : t('{0}, on battery', percent(battery.percent))}
          </h2>
          <p>
            {thirstiest
              ? t('{0} used the most today: {1} of what was used.', thirstiest.name!, percent(thirstiest.share))
              : t('Nothing was counted today. Pip counts while the PC runs on battery.')}
          </p>
          {thirstiest?.isOpen && (
            <div className="care-hero-actions">
              <button type="button" className="care-light" onClick={() => void close(thirstiest)}>
                {t('Close {0}', thirstiest.name!)}
              </button>
              <span>{t('It can ask you to save first')}</span>
            </div>
          )}
        </div>
        <div className="care-tank" aria-hidden="true">
          <div className="care-cell">
            <i style={{ width: `${battery?.percent ?? 0}%` }} />
            <b>{battery ? percent(battery.percent) : '—'}</b>
          </div>
          <span className="care-pip">
            <PipPlane mood="calm" />
          </span>
        </div>
      </section>

      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-note" role="status">
          {message}
        </p>
      )}

      <section className="settings-card" aria-labelledby="battery-rank">
        <div className="care-head">
          <h2 id="battery-rank" className="settings-card-title">
            {t('Who drinks the most')}
          </h2>
          <div className="settings-segmented" role="radiogroup" aria-labelledby="battery-rank">
            {(['today', 'week'] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={period === id}
                className={period === id ? 'active' : ''}
                onClick={() => setPeriod(id)}
              >
                {id === 'today' ? t('Today') : t('7 days')}
              </button>
            ))}
          </div>
        </div>
        {!use.isEnabled ? (
          <p className="settings-muted">{t('This is off. Turn on “Battery use per app” in Settings, under Privacy.')}</p>
        ) : apps.length === 0 ? (
          <p className="settings-muted">{t('Unplug the PC and come back in a few minutes.')}</p>
        ) : (
          <ol className="care-rank">
            {apps.map((app, i) => (
              <li key={app.applicationId} className={i === 0 ? 'first' : ''}>
                <em aria-hidden="true">{i + 1}</em>
                <AppIcon applicationId={app.applicationId!} displayName={app.name!} className="care-app-icon" />
                <div className="care-grow">
                  <div className="care-line">
                    <strong>{app.name}</strong>
                    <small>{timeInFront(app)}</small>
                  </div>
                  <div className="care-bar" aria-hidden="true">
                    <i style={{ width: `${(app.share / widest) * 100}%` }} />
                  </div>
                </div>
                <div className="care-number">
                  <strong>{percent(app.share)}</strong>
                  <small>{t('{0} of a full battery', percent(app.charge))}</small>
                </div>
              </li>
            ))}
            {restShare > 0 && (
              <li className="rest">
                <em aria-hidden="true" />
                <span className="care-app-icon care-rest-icon" aria-hidden="true">
                  ⋯
                </span>
                <div className="care-grow">
                  <div className="care-line">
                    <strong>{t('Windows and everything else')}</strong>
                  </div>
                  <div className="care-bar" aria-hidden="true">
                    <i style={{ width: `${(restShare / widest) * 100}%` }} />
                  </div>
                </div>
                <div className="care-number">
                  <strong>{percent(restShare)}</strong>
                  <small>{t('{0} of a full battery', percent(restCharge))}</small>
                </div>
              </li>
            )}
          </ol>
        )}
        <p className="settings-muted">
          {t('These are estimates: what the battery lost is divided by how hard each app worked the processor. Counted while DeskPilot runs and the PC is on battery.')}
        </p>
      </section>
    </div>
  );
}
