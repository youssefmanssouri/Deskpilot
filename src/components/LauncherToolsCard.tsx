import { useEffect, useState } from 'react';
import { deskpilotApi, IpcError, type ClipboardAppDto, type SearchEngine, type SettingsDto } from '../lib/ipc';
import { t } from '../lib/i18n';
import { foldText } from './appSearch';

const ENGINES: { id: SearchEngine; name: string }[] = [
  { id: 'google', name: 'Google' },
  { id: 'bing', name: 'Bing' },
  { id: 'duckduckgo', name: 'DuckDuckGo' },
];

interface LauncherToolsCardProps {
  settings: SettingsDto;
  busy: boolean;
  /** Saves a change; resolves to false when it failed, which the settings page reports. */
  run: (action: () => Promise<SettingsDto>, done?: string) => Promise<boolean>;
  notice?: string;
  error?: string;
}

/** Switches of the launcher's optional tools. */
export function LauncherToolsCard({ settings, busy, run, notice, error }: LauncherToolsCardProps) {
  const [choosing, setChoosing] = useState(false);
  const { clipboardHistory, clipboardCount, clipboardKept, pcCommands, webSearch, searchEngine, workspaces, conversions, quickTools, bookmarks, filePreviews, appInstalls } = settings;

  const toggle = (id: string, label: string, help: string, on: boolean, change: () => void) => (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label" id={`settings-${id}-label`}>
          {label}
        </span>
        <span className="settings-row-help">{help}</span>
      </div>
      <button
        type="button"
        role="switch"
        className="settings-switch"
        aria-checked={on}
        aria-labelledby={`settings-${id}-label`}
        disabled={busy}
        onClick={change}
      />
    </div>
  );

  const showTour = () =>
    void run(async () => {
      const settings = await deskpilotApi.setTourDone(false);
      await deskpilotApi.openLauncher();
      return settings;
    });

  return (
    <section className="settings-card" aria-labelledby="settings-tools">
      <h2 id="settings-tools" className="settings-card-title">
        {t('Launcher tools')}
      </h2>
      {toggle(
        'clipboard',
        t('Clipboard history'),
        t('Keeps the last 50 things you copy, on this PC only. Type “clip” in the launcher to see them. Turning this off forgets them all.'),
        clipboardHistory,
        () =>
          void run(
            () => deskpilotApi.setClipboardHistory(!clipboardHistory),
            clipboardHistory ? t('Clipboard history is off and everything copied was forgotten.') : undefined
          )
      )}
      {clipboardHistory && (
        <>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">{t('Forget everything copied')}</span>
              <span className="settings-row-help">
                {clipboardCount === 1 ? t('1 item, {0} kept.', clipboardKept) : t('{0} items, {1} kept.', clipboardCount, clipboardKept)}
              </span>
            </div>
            <button
              type="button"
              className="settings-button"
              disabled={busy || clipboardCount === 0}
              onClick={() => void run(() => deskpilotApi.clearClips(), t('Everything copied was forgotten.'))}
            >
              {t('Clear all')}
            </button>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-label">{t('Never remember from')}</span>
              <span className="settings-row-help">{t('Apps whose copies are ignored.')}</span>
            </div>
            <button type="button" className="settings-button" aria-expanded={choosing} onClick={() => setChoosing((c) => !c)}>
              {choosing ? t('Done') : t('Choose apps')}
            </button>
          </div>
          {choosing && <IgnoredApps />}
        </>
      )}
      {toggle(
        'pc-commands',
        t('PC commands'),
        t('Lock, sleep, restart, shut down, sign out, mute and recycle bin. Type “pc” to see them.'),
        pcCommands,
        () => void run(() => deskpilotApi.setPcCommands(!pcCommands))
      )}
      {toggle(
        'web-search',
        t('Web search'),
        t('Offered when nothing on this PC matches. What you type is only sent when you press Enter, by your browser.'),
        webSearch,
        () => void run(() => deskpilotApi.setWebSearch(!webSearch))
      )}
      {webSearch && (
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label" id="settings-engine-label">
              {t('Search with')}
            </span>
          </div>
          <div className="settings-segmented" role="radiogroup" aria-labelledby="settings-engine-label">
            {ENGINES.map((engine) => (
              <button
                key={engine.id}
                type="button"
                role="radio"
                aria-checked={searchEngine === engine.id}
                className={searchEngine === engine.id ? 'active' : ''}
                disabled={busy}
                onClick={() => void run(() => deskpilotApi.setSearchEngine(engine.id))}
              >
                {engine.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-label">{t('Welcome tour')}</span>
          <span className="settings-row-help">{t('Pip shows the quick launcher in five steps.')}</span>
        </div>
        <button type="button" className="settings-button" disabled={busy} onClick={showTour}>
          {t('Show the tour')}
        </button>
      </div>
      {toggle(
        'bookmarks',
        t('Browser bookmarks'),
        t('Finds bookmarks of Chrome, Edge, Firefox, Brave and Vivaldi. They are read on this PC and never sent.'),
        bookmarks,
        () => void run(() => deskpilotApi.setBookmarks(!bookmarks))
      )}
      {toggle(
        'file-previews',
        t('File preview'),
        t('Shows the selected picture, PDF or text next to the results. Only that file is read, on this PC.'),
        filePreviews,
        () => void run(() => deskpilotApi.setFilePreviews(!filePreviews))
      )}
      {toggle(
        'app-installs',
        t('Install apps by typing'),
        t('Type “install” and a name, or “update”. Your words go to winget, the app installer of Windows, which uses the internet.'),
        appInstalls,
        () => void run(() => deskpilotApi.setAppInstalls(!appInstalls))
      )}
      {toggle(
        'workspaces',
        t('Workspaces'),
        t('Type a word to open several apps at once.'),
        workspaces,
        () => void run(() => deskpilotApi.setWorkspaces(!workspaces))
      )}
      {toggle(
        'conversions',
        t('Conversions'),
        t('Length, weight, temperature, time and file size, as in “10 km in miles”. Works offline.'),
        conversions,
        () => void run(() => deskpilotApi.setConversions(!conversions))
      )}
      {toggle(
        'quick-tools',
        t('Quick tools'),
        t('Move windows, emoji, timers, reminders, focus, notes, music, QR codes, disk space, time and passwords. Everything stays on this PC.'),
        quickTools,
        () => void run(() => deskpilotApi.setQuickTools(!quickTools))
      )}
      {notice && (
        <p className="settings-note" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** List of programs to tick, with a filter because a PC has many. */
function IgnoredApps() {
  const [apps, setApps] = useState<ClipboardAppDto[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = (request: Promise<ClipboardAppDto[]>) =>
    request
      .then((list) => {
        // Rows stay where they are when ticked; chosen apps move up the next time it opens.
        setApps((old) => (old ? old.map((a) => list.find((n) => n.program === a.program) ?? a) : list));
        setError(null);
      })
      .catch((err) => setError(IpcError.fromResponse(err).message));

  useEffect(() => {
    void load(deskpilotApi.listClipboardApps());
  }, []);

  const wanted = foldText(filter.trim());
  const shown = apps?.filter((a) => foldText(`${a.name} ${a.program}`).includes(wanted)) ?? [];
  return (
    <div className="settings-app-picker">
      <input
        type="search"
        aria-label={t('Find an app')}
        placeholder={t('Find an app')}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      <ul>
        {shown.map((app) => (
          <li key={app.program}>
            <label>
              <input
                type="checkbox"
                checked={app.ignored}
                onChange={() => void load(deskpilotApi.setClipboardAppIgnored(app.program, !app.ignored))}
              />
              <span>{app.name}</span>
              <span className="settings-row-help">{app.program}</span>
            </label>
          </li>
        ))}
        {apps && shown.length === 0 && <li className="settings-muted">{t('No app matches.')}</li>}
      </ul>
    </div>
  );
}
