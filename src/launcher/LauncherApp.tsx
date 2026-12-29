import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deskpilotApi,
  IpcError,
  type AppPreferenceDto,
  type ApplicationDto,
  type FileResultDto,
  type LaunchHistoryEntryDto,
  type NavigableView,
  type OpenWindowDto,
  type ShortcutStatusDto,
} from '../lib/ipc';
import {
  LAUNCHER_SHOWN_EVENT,
  SETTINGS_CHANGED_EVENT,
  onTauriEvent,
  onWindowFocusChange,
} from '../lib/tauriEnv';
import { applyAppearance } from '../lib/appearance';
import type { SettingsDto } from '../lib/ipc';
import { filterApplications } from '../components/ApplicationCatalog';
import { countLaunches, foldText, matchApplication, MatchTier } from '../components/appSearch';
import { AppIcon } from '../components/AppIcon';
import { canLaunch, canRunAsAdmin } from '../components/launchPolicy';
import { aliasMap } from '../components/useAppPreferences';
import { calculate } from './calculator';
import { matchSettingsPages, type SettingsPage } from './settingsPages';
import { describeLaunchError } from '../components/launchErrorDescription';
import './Launcher.css';
import { applyLanguage, getLanguage, t, translateMessage, useLanguage } from '../lib/i18n';
import { FR_KEYWORDS } from '../lib/fr';

/** Maximum rows per group, so the list never needs much scrolling. */
export const MAX_APP_RESULTS = 7;
export const MAX_RECENT_RESULTS = 5;
const MAX_WINDOW_RESULTS = 4;
/** Pause in typing before files are searched. */
const FILE_SEARCH_DELAY_MS = 80;

export interface LauncherAction {
  id: string;
  label: string;
  /** Extra words that also match this action. */
  keywords: string;
  view: NavigableView;
}

export const LAUNCHER_ACTIONS: LauncherAction[] = [
  { id: 'home', label: 'Open DeskPilot', keywords: 'home deskpilot main window', view: 'home' },
  { id: 'apps', label: 'Browse all apps', keywords: 'apps applications catalog list', view: 'applications' },
  { id: 'processes', label: 'Show running processes', keywords: 'processes tasks running memory', view: 'processes' },
  { id: 'system', label: 'Show system resources', keywords: 'system cpu memory disk drives uptime', view: 'system' },
];

export type LauncherItem =
  | { kind: 'app'; app: ApplicationDto }
  | { kind: 'window'; window: OpenWindowDto }
  | { kind: 'setting'; page: SettingsPage }
  | { kind: 'file'; file: FileResultDto }
  | { kind: 'action'; action: LauncherAction }
  | { kind: 'calculation'; expression: string; result: string };

export interface LauncherGroup {
  label: string;
  items: LauncherItem[];
}

/** Open windows whose title or app name contains every typed word. */
function matchWindows(query: string, windows: OpenWindowDto[]): OpenWindowDto[] {
  if (query.length < 2) return [];
  const words = query.split(/\s+/);
  return windows
    .filter((w) => {
      const text = `${w.title} ${w.appName ?? ''}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .slice(0, MAX_WINDOW_RESULTS);
}

/**
 * Builds the result groups shown in the launcher.
 * - Empty query: pinned apps, then other recent apps, then the DeskPilot actions.
 * - With a query: the result if it is a sum, then matching apps (ranked as in the Apps view),
 *   open windows, DeskPilot actions and Windows settings. Apps that only contain the typed
 *   letters scattered in order are a guess, so they go below those real matches. Files come
 *   last because they arrive a moment later: nothing above them moves, so the selected row
 *   stays the same.
 * Only apps that can be opened and are not hidden are listed.
 */
export function buildLauncherGroups(
  query: string,
  apps: ApplicationDto[],
  history: LaunchHistoryEntryDto[],
  preferences: AppPreferenceDto[] = [],
  windows: OpenWindowDto[] = [],
  files: FileResultDto[] = []
): LauncherGroup[] {
  const q = query.trim().toLowerCase();
  const groups: LauncherGroup[] = [];
  const hidden = new Set(preferences.filter((p) => p.hidden).map((p) => p.applicationId));
  const launchable = apps.filter((a) => canLaunch(a) && !hidden.has(a.id));

  if (!q) {
    const byId = new Map(launchable.map((a) => [a.id, a]));
    const pinned = preferences
      .filter((p) => p.pinned)
      .map((p) => byId.get(p.applicationId))
      .filter((a) => a !== undefined);
    if (pinned.length) groups.push({ label: t('Pinned'), items: pinned.map((app) => ({ kind: 'app', app })) });
    const recent = history
      .map((h) => byId.get(h.applicationId))
      .filter((a) => a !== undefined)
      .filter((a) => !pinned.includes(a))
      .slice(0, MAX_RECENT_RESULTS);
    if (recent.length) groups.push({ label: t('Recent'), items: recent.map((app) => ({ kind: 'app', app })) });
    groups.push({ label: 'DeskPilot', items: LAUNCHER_ACTIONS.map((action) => ({ kind: 'action', action })) });
    return groups;
  }

  const result = calculate(q);
  if (result !== null) {
    groups.push({ label: t('Calculator'), items: [{ kind: 'calculation', expression: query.trim(), result }] });
  }

  const aliases = aliasMap(preferences);
  const matches = filterApplications(launchable, q, countLaunches(history), aliases).slice(
    0,
    MAX_APP_RESULTS
  );
  const appGroup: LauncherGroup = { label: t('Apps'), items: matches.map((app) => ({ kind: 'app', app })) };
  // Fuzzy matches are returned only when no app matches directly, so the first one tells.
  const folded = foldText(q).replace(/\s+/g, ' ');
  const onlyGuesses =
    matches.length > 0 && matchApplication(matches[0], folded, aliases.get(matches[0].id))?.tier === MatchTier.Fuzzy;
  if (matches.length && !onlyGuesses) groups.push(appGroup);

  const openWindows = matchWindows(q, windows);
  if (openWindows.length) {
    groups.push({ label: t('Open windows'), items: openWindows.map((window) => ({ kind: 'window', window })) });
  }

  const actions = LAUNCHER_ACTIONS.filter((a) =>
    `${t(a.label)} ${a.keywords} ${getLanguage() === 'fr' ? (FR_KEYWORDS[`action-${a.id}`] ?? '') : ''}`
      .toLowerCase()
      .split(/\s+/)
      .some((w) => w.startsWith(q))
  );
  if (actions.length) groups.push({ label: 'DeskPilot', items: actions.map((action) => ({ kind: 'action', action })) });

  const pages = matchSettingsPages(q);
  if (pages.length) groups.push({ label: t('Windows settings'), items: pages.map((page) => ({ kind: 'setting', page })) });

  if (onlyGuesses) groups.push(appGroup);

  if (files.length) groups.push({ label: t('Files and folders'), items: files.map((file) => ({ kind: 'file', file })) });
  return groups;
}

/** Stable React key, and the ID shown as busy while an item opens. */
function itemKey(item: LauncherItem): string {
  switch (item.kind) {
    case 'app':
      return item.app.id;
    case 'window':
      return item.window.id;
    case 'setting':
      return `setting-${item.page.id}`;
    case 'file':
      return item.file.id;
    case 'action':
      return `action-${item.action.id}`;
    case 'calculation':
      return 'calculation';
  }
}

const TILE_ICONS = {
  action: 'm9 18 6-6-6-6',
  window: 'M3 5h18v14H3zM3 9h18',
  setting: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 5v4M7 15v4',
  file: 'M14 3H6v18h12V7zM14 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
};

function GlyphTile({ icon }: { icon: keyof typeof TILE_ICONS }) {
  return (
    <span className="launcher-tile launcher-tile--action" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={TILE_ICONS[icon]} />
      </svg>
    </span>
  );
}

/** Icon, text and the Enter hint of each kind of row. */
function describeItem(item: LauncherItem): { tile: React.ReactNode; name: string; meta?: string; hint: string } {
  switch (item.kind) {
    case 'app':
      return {
        tile: <AppIcon applicationId={item.app.id} displayName={item.app.displayName} className="launcher-tile" />,
        name: item.app.displayName,
        meta: item.app.publisher ?? t('Unknown publisher'),
        hint: t('Open ⏎'),
      };
    case 'window':
      return {
        tile: item.window.applicationId ? (
          <AppIcon
            applicationId={item.window.applicationId}
            displayName={item.window.appName ?? item.window.title}
            className="launcher-tile"
          />
        ) : (
          <GlyphTile icon="window" />
        ),
        name: item.window.title,
        meta: item.window.appName ?? undefined,
        hint: t('Switch ⏎'),
      };
    case 'setting':
      return { tile: <GlyphTile icon="setting" />, name: t(item.page.label), hint: t('Open ⏎') };
    case 'file':
      return {
        tile: <GlyphTile icon={item.file.isFolder ? 'folder' : 'file'} />,
        name: item.file.name,
        // The first part is a personal folder such as Documents, which has a local name.
        meta: item.file.folder.replace(/^[^›]+(?= ›|$)/, (root) => t(root)),
        hint: item.file.canOpen ? t('Open ⏎') : t('Show in folder ⏎'),
      };
    case 'action':
      return { tile: <GlyphTile icon="action" />, name: t(item.action.label), hint: t('Go ⏎') };
    case 'calculation':
      return {
        tile: (
          <span className="launcher-tile launcher-tile--action" aria-hidden="true">
            =
          </span>
        ),
        name: item.result,
        meta: item.expression,
        hint: t('Copy ⏎'),
      };
  }
}

interface Notice {
  title: string;
  detail?: string;
}

/** The launcher window is never transparent, so glass is always off here. */
function applySettings(s: SettingsDto) {
  applyAppearance({ theme: s.theme, glassActive: false });
  applyLanguage(s.language);
}

function hideLauncher() {
  void deskpilotApi.hideLauncher().catch(() => {});
}

/**
 * The quick launcher: a small borderless window opened with the global shortcut.
 * Type to search, arrows to move, Enter to open, Esc to close. Ctrl+Enter shows an app in
 * DeskPilot or a file in its folder; Ctrl+Shift+Enter starts an app as administrator.
 */
export function LauncherApp() {
  const language = useLanguage();
  const [query, setQuery] = useState('');
  const [apps, setApps] = useState<ApplicationDto[]>([]);
  const [history, setHistory] = useState<LaunchHistoryEntryDto[]>([]);
  const [preferences, setPreferences] = useState<AppPreferenceDto[]>([]);
  const [windows, setWindows] = useState<OpenWindowDto[]>([]);
  /** File results together with the query they belong to, so older answers are never shown. */
  const [files, setFiles] = useState<{ query: string; results: FileResultDto[] }>({ query: '', results: [] });
  /** Goes up when the file index was refreshed, to search again. */
  const [indexVersion, setIndexVersion] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState<ShortcutStatusDto | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const shownAtRef = useRef<number>(0);
  const hasGainedFocusRef = useRef<boolean>(false);

  const refresh = useCallback(async () => {
    deskpilotApi
      .listOpenWindows()
      .then((w) => setWindows(Array.isArray(w) ? w : []))
      .catch(() => setWindows([]));
    deskpilotApi
      .refreshFileIndex()
      .then(() => setIndexVersion((v) => v + 1))
      .catch(() => {});
    try {
      let list = await deskpilotApi.listApplications();
      // The main window normally discovers apps at startup; scan once if it has not yet.
      if (!Array.isArray(list) || list.length === 0) {
        list = (await deskpilotApi.discoverApplications()).applications;
      }
      setApps(list);
    } catch (err) {
      setNotice({
        title: t('Apps couldn\'t be loaded'),
        detail: IpcError.fromResponse(err).message,
      });
    }
    deskpilotApi
      .getLaunchHistory()
      .then((h) => setHistory(Array.isArray(h) ? h : []))
      .catch(() => setHistory([]));
    deskpilotApi
      .getAppPreferences()
      .then((p) => setPreferences(Array.isArray(p) ? p : []))
      .catch(() => setPreferences([]));
    deskpilotApi
      .getLauncherShortcut()
      .then(setShortcut)
      .catch(() => {});
    deskpilotApi
      .getSettings()
      .then((s) => s && applySettings(s))
      .catch(() => {});
  }, []);

  const reset = useCallback(() => {
    setQuery('');
    setActiveIndex(0);
    setNotice(null);
    setBusyId(null);
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    void refresh();
    reset();
    const offShown = onTauriEvent(LAUNCHER_SHOWN_EVENT, () => {
      shownAtRef.current = Date.now();
      hasGainedFocusRef.current = false;
      reset();
      void refresh();
    });
    // Theme and language changes made in Settings apply to the launcher right away.
    const offSettings = onTauriEvent<SettingsDto>(SETTINGS_CHANGED_EVENT, applySettings);
    // Like other launchers, clicking anywhere else closes it.
    // Ignores transient blur events that occur during initial window creation or within
    // 400ms of being shown before the window has acquired active focus.
    const offFocus = onWindowFocusChange((focused) => {
      if (focused) {
        hasGainedFocusRef.current = true;
        inputRef.current?.focus();
      } else {
        const elapsed = Date.now() - shownAtRef.current;
        if (elapsed < 400 && !hasGainedFocusRef.current) {
          return;
        }
        hideLauncher();
      }
    });
    return () => {
      offShown();
      offSettings();
      offFocus();
    };
  }, [refresh, reset]);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      deskpilotApi
        .searchFiles(text)
        .then((r) => current && setFiles({ query: text, results: Array.isArray(r) ? r : [] }))
        .catch(() => current && setFiles({ query: text, results: [] }));
    }, FILE_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, indexVersion]);

  const groups = useMemo(
    () =>
      buildLauncherGroups(
        query,
        apps,
        history,
        preferences,
        windows,
        files.query === query.trim() ? files.results : []
      ),
    // Group labels and search words depend on the language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, apps, history, preferences, windows, files, language]
  );
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const safeIndex = flat.length ? Math.min(activeIndex, flat.length - 1) : 0;

  /** Runs a request, then closes the launcher; on failure it stays open and says why. */
  const openWith = async (key: string, failure: string, request: () => Promise<unknown>) => {
    setBusyId(key);
    setNotice(null);
    try {
      await request();
      hideLauncher();
      reset();
    } catch (err) {
      setNotice({ title: failure, detail: IpcError.fromResponse(err).message });
    } finally {
      setBusyId(null);
    }
  };

  const launch = async (app: ApplicationDto) => {
    setBusyId(app.id);
    setNotice(null);
    try {
      await deskpilotApi.launchApplication(app.id);
      hideLauncher();
      reset();
    } catch (err) {
      const e = IpcError.fromResponse(err);
      setNotice({
        title: describeLaunchError(e.code).title,
        detail: t('{0} Press Ctrl+Enter to see what to do in DeskPilot.', e.message),
      });
    } finally {
      setBusyId(null);
    }
  };

  const showInDeskPilot = (view: NavigableView, applicationId?: string) => {
    void deskpilotApi.showMainWindow(view, applicationId).catch((err) =>
      setNotice({ title: t('DeskPilot couldn\'t be opened'), detail: IpcError.fromResponse(err).message })
    );
  };

  const copyResult = async (result: string) => {
    try {
      await navigator.clipboard.writeText(result);
      hideLauncher();
      reset();
    } catch {
      setNotice({ title: t('The result couldn\'t be copied'), detail: t('The answer is {0}.', result) });
    }
  };

  const activate = (item: LauncherItem | undefined, how: 'open' | 'details' | 'admin') => {
    if (!item || busyId) return;
    if (item.kind === 'window') {
      void openWith(item.window.id, t('This window couldn\'t be shown'), () => deskpilotApi.switchToWindow(item.window.id));
      return;
    }
    if (item.kind === 'setting') {
      void openWith(itemKey(item), t('Windows Settings couldn\'t be opened'), () =>
        deskpilotApi.openWindowsSetting(item.page.id)
      );
      return;
    }
    if (item.kind === 'file') {
      const { file } = item;
      if (how === 'details' || !file.canOpen) {
        void openWith(file.id, t('The folder couldn\'t be opened'), () => deskpilotApi.showFileInFolder(file.id));
      } else {
        void openWith(file.id, t("{0} couldn't be opened", file.name), () => deskpilotApi.openFile(file.id));
      }
      return;
    }
    if (item.kind === 'calculation') {
      void copyResult(item.result);
      return;
    }
    if (item.kind === 'action') {
      showInDeskPilot(item.action.view);
      return;
    }
    const { app } = item;
    if (how === 'details') {
      showInDeskPilot('applications', app.id);
      return;
    }
    if (how === 'admin') {
      if (canRunAsAdmin(app)) {
        void openWith(app.id, t('The app wasn\'t started as administrator'), () => deskpilotApi.runApplicationAsAdmin(app.id));
      } else {
        setNotice({ title: t('Store apps can\'t be started as administrator'), detail: t('Press Enter to open it normally.') });
      }
      return;
    }
    void launch(app);
  };

  const onKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flat.length) setActiveIndex((safeIndex + 1) % flat.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flat.length) setActiveIndex((safeIndex - 1 + flat.length) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activate(flat[safeIndex], e.ctrlKey ? (e.shiftKey ? 'admin' : 'details') : 'open');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (query) {
        setQuery('');
        setActiveIndex(0);
        setNotice(null);
      } else {
        hideLauncher();
      }
    }
  };

  // Keep the selected row visible when moving with the arrow keys.
  useEffect(() => {
    const el = document.getElementById(`launcher-item-${safeIndex}`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [safeIndex]);

  let rowIndex = -1;
  const selected = flat[safeIndex];
  const activeId = flat.length ? `launcher-item-${safeIndex}` : undefined;

  return (
    <div className="launcher" role="dialog" aria-label={t('DeskPilot quick launcher')}>
      <div className="launcher-search">
        <svg className="launcher-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <line x1="20" y1="20" x2="16.5" y2="16.5" />
        </svg>
        <input
          ref={inputRef}
          className="launcher-input"
          type="text"
          role="combobox"
          aria-label={t('Search apps, windows, files and settings')}
          aria-expanded={flat.length > 0}
          aria-controls="launcher-results"
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          placeholder={t('Search apps, files, windows and settings')}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
            setNotice(null);
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      {notice && (
        <div className="launcher-notice launcher-notice--error" role="alert">
          <strong>{notice.title}</strong>
          {notice.detail && <span>{notice.detail}</span>}
        </div>
      )}

      <ul id="launcher-results" className="launcher-results" role="listbox" aria-label={t('Results')}>
        {groups.length === 0 && (
          <li className="launcher-empty" role="presentation">
            {t('Nothing matches “{0}”.', query)}
          </li>
        )}
        {groups.map((group) => (
          <li key={group.label} role="presentation">
            <div className="launcher-group" role="presentation">
              {group.label}
            </div>
            <ul role="presentation" className="launcher-group-items">
              {group.items.map((item) => {
                rowIndex += 1;
                const index = rowIndex;
                const isSelected = index === safeIndex;
                const key = itemKey(item);
                const { tile, name, meta, hint } = describeItem(item);
                return (
                  <li
                    key={key}
                    id={`launcher-item-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    className={`launcher-item ${isSelected ? 'selected' : ''}`}
                    onMouseMove={() => index !== safeIndex && setActiveIndex(index)}
                    onClick={() => activate(item, 'open')}
                  >
                    {tile}
                    <span className="launcher-item-text">
                      <span className="launcher-item-name">{name}</span>
                      {meta && <span className="launcher-item-meta">{meta}</span>}
                    </span>
                    <span className="launcher-item-hint">{busyId === key ? t('Opening…') : hint}</span>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>

      <div className="launcher-footer">
        {shortcut && !shortcut.registered ? (
          <span className="launcher-shortcut-warning" role="status">
            {shortcut.message && translateMessage(shortcut.message)}
          </span>
        ) : (
          <span className="launcher-footer-keys">
            <kbd>↑</kbd> <kbd>↓</kbd>{' '}{t('Move')}
          </span>
        )}
        {(selected?.kind === 'app' || (selected?.kind === 'file' && selected.file.canOpen)) && (
          <span className="launcher-footer-keys">
            <kbd>Ctrl</kbd> <kbd>{t('Enter')}</kbd> {selected.kind === 'app' ? t('Show in DeskPilot') : t('Show in folder')}
          </span>
        )}
        {selected?.kind === 'app' && canRunAsAdmin(selected.app) && (
          <span className="launcher-footer-keys">
            <kbd>Ctrl</kbd> <kbd>{t('Shift')}</kbd> <kbd>{t('Enter')}</kbd>{' '}{t('Run as admin')}
          </span>
        )}
        <span className="launcher-footer-keys">
          <kbd>{t('Esc')}</kbd>{' '}{t('Close')}
        </span>
      </div>
    </div>
  );
}
