import { useEffect, useState, type ReactNode } from 'react';
import { clearChat } from '../lib/askPip';
import { t } from '../lib/i18n';
import { deskpilotApi, IpcError, type ApplicationDto, type SettingsDto } from '../lib/ipc';
import { AppIcon } from './AppIcon';
import './CareViews.css';

interface CardProps {
  settings: SettingsDto;
  onChange: (settings: SettingsDto) => void;
}

/** Saves one change at a time and shows what went wrong. */
function useSave(onChange: CardProps['onChange']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (request: () => Promise<SettingsDto>) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await request());
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}

function Row({ id, label, help, children }: { id: string; label: string; help: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label" id={id}>
          {label}
        </span>
        <span className="settings-row-help">{help}</span>
      </div>
      {children}
    </div>
  );
}

function Switch({ id, on, busy, onClick }: { id: string; on: boolean; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      className="settings-switch"
      aria-checked={on}
      aria-labelledby={id}
      disabled={busy}
      onClick={onClick}
    />
  );
}

/** Closing apps nobody uses. Off until the user turns it on. */
export function AutoCloseCard({ settings, onChange }: CardProps) {
  const { busy, error, save } = useSave(onChange);
  const [apps, setApps] = useState<ApplicationDto[]>([]);
  const isOn = settings.autoClose;
  useEffect(() => {
    if (!isOn) return;
    deskpilotApi
      .listApplications()
      .then((list) => Array.isArray(list) && setApps(list))
      .catch(() => {});
  }, [isOn]);

  const kept = settings.keptOpen ?? [];
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.displayName;
  return (
    <section className="settings-card" aria-labelledby="settings-auto-close">
      <h2 id="settings-auto-close" className="settings-card-title">
        {t('Close apps you don’t use')}
      </h2>
      <Row
        id="settings-auto-close-label"
        label={t('Close unused apps')}
        help={t('Off until you turn it on. Windows tells you 10 minutes before, and you can keep the app open.')}
      >
        <Switch
          id="settings-auto-close-label"
          on={isOn}
          busy={busy}
          onClick={() => void save(() => deskpilotApi.setAutoClose(!isOn))}
        />
      </Row>
      {isOn && (
        <>
          <Row
            id="settings-auto-close-hours-label"
            label={t('Close after')}
            help={t('Time since you last used the app, while the PC is awake.')}
          >
            <div className="settings-segmented" role="radiogroup" aria-labelledby="settings-auto-close-hours-label">
              {[2, 4, 8].map((hours) => (
                <button
                  key={hours}
                  type="button"
                  role="radio"
                  aria-checked={settings.autoCloseHours === hours}
                  className={settings.autoCloseHours === hours ? 'active' : ''}
                  disabled={busy}
                  onClick={() => settings.autoCloseHours !== hours && void save(() => deskpilotApi.setAutoCloseHours(hours))}
                >
                  {t('{0} hours', hours)}
                </button>
              ))}
            </div>
          </Row>
          <Row
            id="settings-auto-close-busy-label"
            label={t('Never closed while busy')}
            help={t('Downloads, music, calls and full-screen games. An app with unsaved work can ask you first. A browser may not reopen its tabs, so add it below if you want to keep them.')}
          >
            <span className="care-always">{t('Always on')}</span>
          </Row>
          <Row
            id="settings-kept-open-label"
            label={t('Always keep open')}
            help={t('These apps are never closed.')}
          >
            <div className="care-chips">
              {kept.map((id) => {
                const name = nameOf(id) ?? t('App that is no longer installed');
                return (
                  <span key={id}>
                    <AppIcon applicationId={id} displayName={name} className="care-chip-icon" />
                    {name}
                    <button
                      type="button"
                      aria-label={t('Take out {0}', name)}
                      disabled={busy}
                      onClick={() => void save(() => deskpilotApi.setAppKeptOpen(id, false))}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
              <select
                className="care-select"
                aria-label={t('Add app')}
                value=""
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) void save(() => deskpilotApi.setAppKeptOpen(id, true));
                }}
              >
                <option value="">{t('Add app')}</option>
                {apps
                  .filter((a) => !kept.includes(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.displayName}
                    </option>
                  ))}
              </select>
            </div>
          </Row>
        </>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Windows notifications about the PC itself. */
export function RemindersCard({ settings, onChange }: CardProps) {
  const { busy, error, save } = useSave(onChange);
  return (
    <section className="settings-card" aria-labelledby="settings-reminders">
      <h2 id="settings-reminders" className="settings-card-title">
        {t('Reminders')}
      </h2>
      <Row
        id="settings-storage-label"
        label={t('Storage is almost full')}
        help={t('Windows tells you when a drive has little space left, at most once a day.')}
      >
        <div className="settings-inline">
          <select
            className="care-select"
            aria-label={t('Tell me below')}
            value={settings.storageAlertPercent}
            disabled={busy || !settings.storageAlerts}
            onChange={(e) => {
              const percent = Number(e.target.value);
              void save(() => deskpilotApi.setStorageAlertPercent(percent));
            }}
          >
            {[5, 10, 15, 20].map((percent) => (
              <option key={percent} value={percent}>
                {t('Below {0}%', percent)}
              </option>
            ))}
          </select>
          <Switch
            id="settings-storage-label"
            on={settings.storageAlerts}
            busy={busy}
            onClick={() => void save(() => deskpilotApi.setStorageAlerts(!settings.storageAlerts))}
          />
        </div>
      </Row>
      <Row
        id="settings-drain-label"
        label={t('An app drains the battery')}
        help={
          settings.batteryUse
            ? t('When one app uses a lot of the battery in half an hour, at most once a day.')
            : t('Needs “Battery use per app”, under Privacy.')
        }
      >
        <Switch
          id="settings-drain-label"
          on={settings.batteryUse && settings.batteryAlerts}
          busy={busy || !settings.batteryUse}
          onClick={() => void save(() => deskpilotApi.setBatteryAlerts(!settings.batteryAlerts))}
        />
      </Row>
      <Row
        id="settings-downloads-label"
        label={t('Check new downloads')}
        help={t('Microsoft Defender checks each finished download in your Downloads folder. You only hear about harmful ones.')}
      >
        <Switch
          id="settings-downloads-label"
          on={settings.checkDownloads}
          busy={busy}
          onClick={() => void save(() => deskpilotApi.setCheckDownloads(!settings.checkDownloads))}
        />
      </Row>
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Where Pip's answers come from and what may be sent for them. */
export function AskPipCard({ settings, onChange }: CardProps) {
  const { busy, error, save } = useSave(onChange);
  const set = (part: 'page' | 'online' | 'settings', enabled: boolean) => void save(() => deskpilotApi.setAskPip(part, enabled));
  const isOnline = settings.askPipOnline;
  return (
    <section className="settings-card" aria-labelledby="settings-ask-pip">
      <h2 id="settings-ask-pip" className="settings-card-title">
        {t('Ask Pip')}
      </h2>
      <Row id="settings-ask-page" label={t('Assistant')} help={t('Answers questions about DeskPilot. Turning it off removes it from the menu.')}>
        <Switch id="settings-ask-page" on={settings.askPip} busy={busy} onClick={() => set('page', !settings.askPip)} />
      </Row>
      {settings.askPip && (
        <>
          <Row
            id="settings-ask-online"
            label={t('Online answers')}
            help={t('Off: Pip uses the guide on this PC. On: your question and the last messages of the chat go to Pip’s service at Cloudflare, which understands any question.')}
          >
            <Switch id="settings-ask-online" on={isOnline} busy={busy} onClick={() => set('online', !isOnline)} />
          </Row>
          {isOnline && (
            <Row id="settings-ask-settings" label={t('Let Pip see my settings')} help={t('So Pip can say what is on or off on your PC. Never file names, apps or history.')}>
              <Switch id="settings-ask-settings" on={settings.askPipSettings} busy={busy} onClick={() => set('settings', !settings.askPipSettings)} />
            </Row>
          )}
          <Row id="settings-ask-clear" label={t('Chat')} help={t('Gone when you close DeskPilot.')}>
            <button type="button" className="settings-button" onClick={clearChat}>
              {t('Clear now')}
            </button>
          </Row>
        </>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
