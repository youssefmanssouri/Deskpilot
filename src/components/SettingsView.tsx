import { useEffect, useRef, useState } from 'react';
import {
  deskpilotApi,
  IpcError,
  type SettingsDto,
  type StartupStatusDto,
  type ThemePreference,
} from '../lib/ipc';
import { applyAppearance } from '../lib/appearance';
import { setWhenOpen, useWhenOpen, WHEN_OPEN, type WhenOpen } from '../lib/openApps';
import { setSkyPreference, SKIES, useSkyPreference, type SkyPreference } from '../lib/sky';
import { checkForUpdate, useUpdates } from '../lib/updates';
import { openReleasePage, UpdateButton, updateSize } from './UpdateCard';
import { LauncherToolsCard } from './LauncherToolsCard';
import { AskPipCard, AutoCloseCard, RemindersCard } from './CareCards';
import { SavedTextCard, WebsitesCard, WorkspacesCard } from './LauncherItemCards';
import { setPipEnabled, usePipEnabled } from './pipRules';
import './SettingsView.css';
import { applyLanguage, getLanguage, t, translateMessage, type LanguagePreference } from '../lib/i18n';

/**
 * Builds a shortcut string ("Ctrl+Alt+K") from a key press, or returns null while only
 * modifiers are held or for keys DeskPilot does not accept. The backend validates again.
 */
export function shortcutFromKeyEvent(e: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): string | null {
  let key: string | null = null;
  // Prefer the physical key code so AZERTY/QWERTY and Shift do not change the letter.
  const code = e.code ?? '';
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (code === 'Space' || e.key === ' ') key = 'Space';
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) key = e.key;
  else if (/^[a-z0-9]$/i.test(e.key)) key = e.key.toUpperCase();
  if (!key) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Win');
  parts.push(key);
  return parts.join('+');
}

const SKY_LABELS: Record<SkyPreference, string> = {
  auto: 'Auto',
  aurora: 'Aurora',
  sunset: 'Sunset',
  ocean: 'Ocean',
  violet: 'Violet',
  mono: 'Mono',
};
const SKY_CHOICES = (['auto', ...SKIES] as const).map((id) => ({ id, label: SKY_LABELS[id] }));

const THEMES: { id: ThemePreference; label: string }[] = [
  { id: 'system', label: 'Use Windows setting' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const LANGUAGES: { id: LanguagePreference; label: string }[] = [
  { id: 'system', label: 'Use Windows setting' },
  { id: 'en', label: 'English' },
  { id: 'fr', label: 'Français' },
];

type Section = 'appearance' | 'apps' | 'launcher' | 'tools' | 'startup' | 'privacy' | 'updates';

interface StartupNotice {
  kind: 'warning' | 'error';
  message: string;
}

function getStartupNotice(status: StartupStatusDto): StartupNotice | null {
  switch (status.state) {
    case 'disabled':
    case 'enabled':
      return null;
    case 'stale':
      return {
        kind: 'warning',
        message:
          t('DeskPilot found a stale startup entry from a previous installation. Automatic changes are disabled to protect your startup configuration.'),
      };
    case 'otherInstall':
      return {
        kind: 'warning',
        message:
          t('Another DeskPilot installation is registered to start with Windows. Automatic changes are disabled here.'),
      };
    case 'unrecognized':
      return {
        kind: 'warning',
        message:
          t('The existing Windows startup entry is unrecognized. Automatic changes are disabled to avoid modifying it.'),
      };
    case 'unavailable':
      switch (status.errorCode) {
        case 'PERMISSION_DENIED':
          return {
            kind: 'error',
            message: t('Permission denied while checking the Windows startup list.'),
          };
        case 'INVALID_STARTUP_STATE':
          return {
            kind: 'error',
            message: t('DeskPilot couldn\'t verify the Windows startup state.'),
          };
        case 'OPERATION_FAILED':
        default:
          return {
            kind: 'error',
            message: t('DeskPilot couldn\'t check the Windows startup list.'),
          };
      }
  }
}

function startupMutationErrorMessage(err: unknown): string {
  const { code } = IpcError.fromResponse(err);
  switch (code) {
    case 'PERMISSION_DENIED':
      return t('Permission denied while updating the Windows startup list.');
    case 'STARTUP_CONFLICT':
      return t('Another or stale DeskPilot startup entry already exists and was not modified.');
    case 'INVALID_STARTUP_STATE':
      return t('The current Windows startup state does not allow this change.');
    case 'OPERATION_FAILED':
    default:
      return t('DeskPilot could not update the Windows startup list.');
  }
}

export interface SettingsViewProps {
  /** Lets the rest of the app drop its copy of the history after it is cleared. */
  onHistoryCleared?: () => void;
}

const WHEN_OPEN_LABELS: Record<WhenOpen, string> = { ask: 'Ask me', switch: 'Switch to it', again: 'Open another' };

/**
 * Settings: theme, sky, glass effect, Store apps, launcher shortcut, start with Windows, launch
 * history and updates.
 * Every change is saved by the backend immediately; errors are shown next to the setting.
 */
export function SettingsView({ onHistoryCleared }: SettingsViewProps) {
  const [settings, setSettings] = useState<SettingsDto | null>(null);
  const showPip = usePipEnabled();
  const sky = useSkyPreference();
  const whenOpen = useWhenOpen();
  const updates = useUpdates();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});
  const [notice, setNotice] = useState<Partial<Record<Section, string>>>({});
  const [busy, setBusy] = useState<Section | null>(null);
  const [startupBusy, setStartupBusy] = useState(false);
  const [startupUnconfirmed, setStartupUnconfirmed] = useState(false);
  const startupPendingRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [captured, setCaptured] = useState<string | null>(null);
  const captureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    deskpilotApi
      .getSettings()
      .then((s) => {
        setSettings(s);
        setStartupUnconfirmed(false);
        applyAppearance(s);
      })
      .catch((err) => setLoadError(IpcError.fromResponse(err).message || t('Settings could not be loaded.')));
  }, []);

  useEffect(() => {
    if (recording) captureRef.current?.focus();
  }, [recording]);

  const run = async (
    section: Section,
    action: () => Promise<SettingsDto>,
    done?: string,
    formatError?: (err: unknown) => string
  ) => {
    setBusy(section);
    setErrors((e) => ({ ...e, [section]: undefined }));
    setNotice((n) => ({ ...n, [section]: undefined }));
    try {
      const next = await action();
      setSettings(next);
      setStartupUnconfirmed(false);
      applyAppearance(next);
      applyLanguage(next.language);
      if (done) setNotice((n) => ({ ...n, [section]: done }));
      return true;
    } catch (err) {
      const message =
        formatError?.(err) ?? (IpcError.fromResponse(err).message || t('That change could not be saved.'));
      setErrors((e) => ({ ...e, [section]: message }));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggleStartup = async (nextEnabled: boolean) => {
    if (startupPendingRef.current) return;
    startupPendingRef.current = true;
    setStartupBusy(true);
    setErrors((e) => ({ ...e, startup: undefined }));
    setNotice((n) => ({ ...n, startup: undefined }));
    try {
      await deskpilotApi.setStartWithWindows(nextEnabled);
    } catch (err) {
      setErrors((e) => ({ ...e, startup: startupMutationErrorMessage(err) }));
      startupPendingRef.current = false;
      setStartupBusy(false);
      return;
    }

    try {
      const refreshed = await deskpilotApi.getSettings();
      setSettings(refreshed);
      setStartupUnconfirmed(false);
      applyAppearance(refreshed);
    } catch {
      setStartupUnconfirmed(true);
    } finally {
      startupPendingRef.current = false;
      setStartupBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="settings-view" role="region" aria-label={t('Settings')}>
        <p className="settings-error" role="alert">
          {loadError}
        </p>
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="settings-view" role="region" aria-label={t('Settings')}>
        <p className="settings-muted">{t('Loading settings…')}</p>
      </div>
    );
  }

  const startupState = settings.startupStatus.state;
  const canToggleStartup =
    !startupUnconfirmed && (startupState === 'disabled' || startupState === 'enabled');
  const startupNotice: StartupNotice | null = startupUnconfirmed
    ? {
        kind: 'error',
        message:
          t('The startup setting was updated, but its current status could not be confirmed. Automatic changes are paused until settings refresh.'),
      }
    : getStartupNotice(settings.startupStatus);

  return (
    <div className="settings-view" role="region" aria-label={t('Settings')}>
      {/* Updates */}
      <section className="settings-card" aria-labelledby="settings-updates">
        <h2 id="settings-updates" className="settings-card-title">
          {t('Updates')}
        </h2>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">DeskPilot {updates.installed}</span>
            <span className="settings-row-help" aria-live="polite">
              {updates.phase === 'checking'
                ? t('Checking…')
                : updates.available
                  ? t('DeskPilot {0} is ready ({1}).', updates.available.version, updateSize(updates.available.sizeBytes))
                  : updates.checkedAt
                    ? t('You’re up to date. Last checked: {0}.', new Date(updates.checkedAt).toLocaleString(getLanguage()))
                    : t('Not checked yet.')}
            </span>
          </div>
          <div className="settings-inline">
            {updates.available && updates.phase === 'idle' ? (
              <>
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => openReleasePage(updates.available!.version)}
                >
                  {t('What’s new')}
                </button>
                <UpdateButton available={updates.available} />
              </>
            ) : (
              <button
                type="button"
                className="settings-button"
                disabled={updates.phase !== 'idle'}
                onClick={() => void checkForUpdate()}
              >
                {t('Check now')}
              </button>
            )}
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-check-updates-label">
              {t('Check for updates')}
            </span>
            <span className="settings-row-help">
              {t('Asks GitHub whether there is a newer version when DeskPilot opens and every few hours. Nothing about you or your PC is sent.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.checkUpdates}
            aria-labelledby="settings-check-updates-label"
            disabled={busy === 'updates'}
            onClick={() => void run('updates', () => deskpilotApi.setCheckUpdates(!settings.checkUpdates))}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-update-alerts-label">
              {t('Tell me about a new DeskPilot')}
            </span>
            <span className="settings-row-help">
              {t('Shows a Windows notification, once for each new version.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.checkUpdates && settings.updateAlerts}
            aria-labelledby="settings-update-alerts-label"
            disabled={busy === 'updates' || !settings.checkUpdates}
            onClick={() => void run('updates', () => deskpilotApi.setUpdateAlerts(!settings.updateAlerts))}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-app-update-alerts-label">
              {t('Tell me about updates of my apps')}
            </span>
            <span className="settings-row-help">
              {settings.appInstalls
                ? t('Every few hours winget, the app installer of Windows, downloads Microsoft’s list of apps and compares it with yours on this PC. You get at most one notification a day, and nothing is updated by itself.')
                : t('Needs “Install apps by typing”, under Launcher tools.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.appInstalls && settings.appUpdateAlerts}
            aria-labelledby="settings-app-update-alerts-label"
            disabled={busy === 'updates' || !settings.appInstalls}
            onClick={() => void run('updates', () => deskpilotApi.setAppUpdateAlerts(!settings.appUpdateAlerts))}
          />
        </div>
        {(errors.updates || updates.error) && (
          <p className="settings-error" role="alert">
            {errors.updates ?? translateMessage(updates.error!)}
          </p>
        )}
      </section>

      <AutoCloseCard settings={settings} onChange={setSettings} />
      <AskPipCard settings={settings} onChange={setSettings} />
      <RemindersCard settings={settings} onChange={setSettings} />

      {/* Appearance */}
      <section className="settings-card" aria-labelledby="settings-appearance">
        <h2 id="settings-appearance" className="settings-card-title">
          {t('Appearance')}
        </h2>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-theme-label">
              {t('Theme')}
            </span>
            <span className="settings-row-help">{t('Applies to DeskPilot and the quick launcher.')}</span>
          </div>
          <div className="settings-segmented" role="radiogroup" aria-labelledby="settings-theme-label">
            {THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                role="radio"
                aria-checked={settings.theme === theme.id}
                className={settings.theme === theme.id ? 'active' : ''}
                disabled={busy === 'appearance'}
                onClick={() => settings.theme !== theme.id && run('appearance', () => deskpilotApi.setTheme(theme.id))}
              >
                {t(theme.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-sky-label">
              {t('Sky')}
            </span>
            <span className="settings-row-help">
              {t('Colours the background, buttons and charts. Auto follows the time of day.')}
            </span>
          </div>
          <div className="settings-skies" role="radiogroup" aria-labelledby="settings-sky-label">
            {SKY_CHOICES.map((choice) => (
              <button
                key={choice.id}
                type="button"
                role="radio"
                aria-checked={sky === choice.id}
                onClick={() => setSkyPreference(choice.id)}
              >
                <span className="settings-sky-swatch" data-sky={choice.id} aria-hidden="true" />
                {t(choice.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-opening-label">
              {t('Opening animation')}
            </span>
            <span className="settings-row-help">
              {t('Pip draws the logo when DeskPilot opens, even when Windows animations are off.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.openingAnimation}
            aria-labelledby="settings-opening-label"
            disabled={busy === 'appearance'}
            onClick={() => void run('appearance', () => deskpilotApi.setOpeningAnimation(!settings.openingAnimation))}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-language-label">
              {t('Language')}
            </span>
            <span className="settings-row-help">{t('Names of apps and files are never translated.')}</span>
          </div>
          <div className="settings-segmented" role="radiogroup" aria-labelledby="settings-language-label">
            {LANGUAGES.map((l) => (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={settings.language === l.id}
                className={settings.language === l.id ? 'active' : ''}
                disabled={busy === 'appearance'}
                onClick={() => settings.language !== l.id && run('appearance', () => deskpilotApi.setLanguage(l.id))}
              >
                {t(l.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-pip-label">
              {t('Pip, your co-pilot')}
            </span>
            <span className="settings-row-help">
              {t('A little pilot on Home who reacts to your PC and counts the apps you open as flights.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={showPip}
            aria-labelledby="settings-pip-label"
            onClick={() => setPipEnabled(!showPip)}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-glass-label">
              {t('Glass effect')}
            </span>
            <span className="settings-row-help">
              {t('See-through cards over the sky you choose.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.glassEffect}
            aria-labelledby="settings-glass-label"
            disabled={busy === 'appearance'}
            onClick={() => run('appearance', () => deskpilotApi.setGlassEffect(!settings.glassEffect))}
          />
        </div>
        {errors.appearance && (
          <p className="settings-error" role="alert">
            {errors.appearance}
          </p>
        )}
      </section>

      {/* Apps */}
      <section className="settings-card" aria-labelledby="settings-apps">
        <h2 id="settings-apps" className="settings-card-title">
          {t('Apps')}
        </h2>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-when-open-label">
              {t('When an app is already open')}
            </span>
            <span className="settings-row-help">
              {t('Works for apps you open from DeskPilot. In the quick launcher, Enter switches to the app and Ctrl+Enter opens another window.')}
            </span>
          </div>
          <div className="settings-segmented" role="radiogroup" aria-labelledby="settings-when-open-label">
            {WHEN_OPEN.map((choice) => (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={whenOpen === choice}
                className={whenOpen === choice ? 'active' : ''}
                onClick={() => setWhenOpen(choice)}
              >
                {t(WHEN_OPEN_LABELS[choice])}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-store-apps-label">
              {t('Microsoft Store apps')}
            </span>
            <span className="settings-row-help">
              {t('Also list apps such as Calculator, Settings and Terminal. Use Refresh in Apps to update an open list.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.storeApps}
            aria-labelledby="settings-store-apps-label"
            disabled={busy === 'apps'}
            onClick={() => run('apps', () => deskpilotApi.setStoreApps(!settings.storeApps))}
          />
        </div>
        {errors.apps && (
          <p className="settings-error" role="alert">
            {errors.apps}
          </p>
        )}
      </section>

      {/* Quick launcher */}
      <section className="settings-card" aria-labelledby="settings-launcher">
        <h2 id="settings-launcher" className="settings-card-title">
          {t('Quick launcher')}
        </h2>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('Shortcut')}</span>
            <span className="settings-row-help">
              {settings.shortcutRegistered && !settings.shortcutMessage
                ? t('Opens the quick launcher from any app.')
                : (settings.shortcutMessage && translateMessage(settings.shortcutMessage)) ?? t('The shortcut is not active.')}
            </span>
          </div>
          {!recording ? (
            <div className="settings-inline">
              <kbd className={`settings-kbd ${settings.shortcutRegistered && !settings.shortcutMessage ? '' : 'warning'}`.trim()}>
                {settings.launcherShortcutLabel}
              </kbd>
              <button
                type="button"
                className="settings-button"
                onClick={() => {
                  setCaptured(null);
                  setErrors((e) => ({ ...e, launcher: undefined }));
                  setNotice((n) => ({ ...n, launcher: undefined }));
                  setRecording(true);
                }}
              >
                {t('Change')}
              </button>
            </div>
          ) : (
            <div className="settings-inline">
              <div
                ref={captureRef}
                className="settings-capture"
                tabIndex={0}
                role="textbox"
                aria-label={t('Press the new shortcut')}
                aria-live="polite"
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey) {
                    e.preventDefault();
                    setRecording(false);
                    return;
                  }
                  if (e.key === 'Tab') return;
                  e.preventDefault();
                  const combo = shortcutFromKeyEvent(e);
                  if (combo) setCaptured(combo);
                }}
              >
                {captured ?? t('Press the new shortcut…')}
              </div>
              <button
                type="button"
                className="settings-button primary"
                disabled={!captured || busy === 'launcher'}
                onClick={async () => {
                  if (!captured) return;
                  const ok = await run(
                    'launcher',
                    () => deskpilotApi.setLauncherShortcut(captured),
                    t('The quick launcher now opens with {0}.', captured)
                  );
                  if (ok) setRecording(false);
                }}
              >
                {t('Save')}
              </button>
              <button type="button" className="settings-button" onClick={() => setRecording(false)}>
                {t('Cancel')}
              </button>
            </div>
          )}
        </div>
        {recording && (
          <p className="settings-muted">
            {t('Use Ctrl, Alt or Win together with a letter, a digit, Space or F1–F24. Esc cancels.')}
          </p>
        )}
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-files-label">
              {t('Find files and folders')}
            </span>
            <span className="settings-row-help">
              {t('Searches names in Desktop, Documents, Downloads, Pictures, Music and Videos. The list stays in memory on this PC and searching never reads what is in the files.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.fileSearch}
            aria-labelledby="settings-files-label"
            disabled={busy === 'launcher'}
            onClick={() => void run('launcher', () => deskpilotApi.setFileSearch(!settings.fileSearch))}
          />
        </div>
        {notice.launcher && (
          <p className="settings-note" role="status">
            {notice.launcher}
          </p>
        )}
        {errors.launcher && (
          <p className="settings-error" role="alert">
            {errors.launcher}
          </p>
        )}
      </section>

      <LauncherToolsCard
        settings={settings}
        busy={busy === 'tools'}
        run={(action, done) => run('tools', action, done)}
        notice={notice.tools}
        error={errors.tools}
      />
      {settings.workspaces && <WorkspacesCard />}
      <WebsitesCard />
      <SavedTextCard />

      {/* Startup */}
      <section className="settings-card" aria-labelledby="settings-startup">
        <h2 id="settings-startup" className="settings-card-title">
          {t('Startup')}
        </h2>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-autostart-label">
              {t('Start with Windows')}
            </span>
            <span className="settings-row-help" id="settings-autostart-help">
              {t('Starts in the tray when you sign in, so the shortcut always works.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={!startupUnconfirmed && startupState === 'enabled'}
            aria-labelledby="settings-autostart-label"
            aria-describedby={startupNotice ? 'settings-autostart-status' : 'settings-autostart-help'}
            disabled={!canToggleStartup || startupBusy}
            onClick={() => {
              if (!canToggleStartup) return;
              void toggleStartup(startupState === 'disabled');
            }}
          />
        </div>
        {startupNotice && (
          <p
            id="settings-autostart-status"
            className={startupNotice.kind === 'error' ? 'settings-error' : 'settings-note'}
            role={startupNotice.kind === 'error' ? 'alert' : 'status'}
          >
            {startupNotice.message}
          </p>
        )}
        {errors.startup && (
          <p className="settings-error" role="alert">
            {errors.startup}
          </p>
        )}
      </section>

      {/* Privacy */}
      <section className="settings-card" aria-labelledby="settings-privacy">
        <h2 id="settings-privacy" className="settings-card-title">
          {t('Privacy')}
        </h2>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-history-label">
              {t('Remember recent apps')}
            </span>
            <span className="settings-row-help">
              {t('Remembers up to 100 apps you opened, when and how often, on this PC only. Turning this off also deletes the list.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.historyEnabled}
            aria-labelledby="settings-history-label"
            disabled={busy === 'privacy'}
            onClick={async () => {
              const turningOff = settings.historyEnabled;
              const ok = await run(
                'privacy',
                () => deskpilotApi.setHistoryEnabled(!settings.historyEnabled),
                turningOff ? t('Recent apps are off and the list was deleted.') : undefined
              );
              if (ok && turningOff) onHistoryCleared?.();
            }}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-screen-time-label">
              {t('Screen time')}
            </span>
            <span className="settings-row-help">
              {t('Counts how long each app is in front while DeskPilot runs, for the last 7 days. It stays on this PC. Turning this off also deletes it.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.screenTime}
            aria-labelledby="settings-screen-time-label"
            disabled={busy === 'privacy'}
            onClick={() => void run(
                'privacy',
                () => deskpilotApi.setScreenTime(!settings.screenTime),
                settings.screenTime ? t('Screen time is off and what was counted is deleted.') : undefined
              )}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-battery-use-label">
              {t('Battery use per app')}
            </span>
            <span className="settings-row-help">
              {t('Counts how much each app uses while the PC runs on battery, for the last 7 days. It stays on this PC. Turning this off also deletes it.')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="settings-switch"
            aria-checked={settings.batteryUse}
            aria-labelledby="settings-battery-use-label"
            disabled={busy === 'privacy'}
            onClick={() => void run(
                'privacy',
                () => deskpilotApi.setBatteryUse(!settings.batteryUse),
                settings.batteryUse ? t('Battery use is off and what was counted is deleted.') : undefined
              )}
          />
        </div>
        {notice.privacy && (
          <p className="settings-note" role="status">
            {notice.privacy}
          </p>
        )}
        {errors.privacy && (
          <p className="settings-error" role="alert">
            {errors.privacy}
          </p>
        )}
      </section>
    </div>
  );
}
