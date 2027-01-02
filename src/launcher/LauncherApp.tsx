import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deskpilotApi,
  IpcError,
  type AppPreferenceDto,
  type BookmarkDto,
  type DiskSpaceDto,
  type ApplicationDto,
  type ClipDto,
  type FileResultDto,
  type LaunchHistoryEntryDto,
  type LauncherItemsDto,
  type LevelId,
  type LevelsDto,
  type NavigableView,
  type OpenWindowDto,
  type PcFactsDto,
  type ShortcutStatusDto,
  type TimerDto,
  type WorkspaceDto,
} from '../lib/ipc';
import {
  LAUNCHER_SHOWN_EVENT,
  SETTINGS_CHANGED_EVENT,
  TIMERS_CHANGED_EVENT,
  onTauriEvent,
  onWindowFocusChange,
} from '../lib/tauriEnv';
import { applyAppearance } from '../lib/appearance';
import type { SettingsDto } from '../lib/ipc';
import { filterApplications } from '../components/ApplicationCatalog';
import { countLaunches, foldText, matchApplication, MatchTier } from '../components/appSearch';
import { AppIcon, PixelCanvas } from '../components/AppIcon';
import { canLaunch, canRunAsAdmin } from '../components/launchPolicy';
import { aliasMap } from '../components/useAppPreferences';
import { calculate } from './calculator';
import { matchSettingsPages, type SettingsPage } from './settingsPages';
import { clipDetail, clipName, clipQuery, filterClips, groupClipsByDay } from './clips';
import { matchPcCommands, PC_COMMANDS, type Confirmation, type PcCommand } from './pcCommands';
import { GLOBE_ICON, parseShortcut, SEARCH_SITES, type SearchSite } from './webSearch';
import { AskPanel } from './AskPanel';
import { getWhenOpen, groupByApp } from '../lib/openApps';
import { openLabel } from '../components/AlreadyOpen';
import { ActionsMenu, type MenuAction } from './ActionsMenu';
import { emojiQuery, loadEmoji, type EmojiList } from './emoji';
import { GlyphTile } from './GlyphTile';
import { copyQrPicture, QrPanel } from './QrPanel';
import { MusicPanel, useMusic } from './MusicPanel';
import { installQuery, isFocusQuery, formatSpace, needsFacts, needsLevels, needsSpace, quickGroups, quickItemKey, type InstallAnswer, type QuickItem, type QuickTools } from './quickItems';
import { describeQuickItem, type RowText } from './quickRows';
import { PreviewPane } from './PreviewPane';
import { TakeoffPanel } from './TakeoffPanel';
import { TourPanel, tourSteps } from './TourPanel';
import { forgetPasswords } from './timeTools';
import { parseTimer } from './timers';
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
const INSTALL_SEARCH_DELAY_MS = 600;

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
  { id: 'files', label: 'Rename or convert many files', keywords: 'files rename batch convert resize pictures photos jpg png images', view: 'files' },
  { id: 'processes', label: 'Show running processes', keywords: 'processes tasks running memory', view: 'processes' },
  { id: 'system', label: 'Show system resources', keywords: 'system cpu memory disk drives uptime', view: 'system' },
];

export type LauncherItem =
  /** `windows` are those it has open now. */
  | { kind: 'app'; app: ApplicationDto; windows?: OpenWindowDto[] }
  /** Opens one more window of an app that is open. */
  | { kind: 'app-again'; app: ApplicationDto }
  | { kind: 'window'; window: OpenWindowDto }
  | { kind: 'setting'; page: SettingsPage }
  /** `bytes` is shown where size is what matters. */
  | { kind: 'file'; file: FileResultDto; bytes?: number }
  | { kind: 'bookmark'; bookmark: BookmarkDto }
  | { kind: 'action'; action: LauncherAction }
  | { kind: 'calculation'; expression: string; result: string }
  | { kind: 'clip'; clip: ClipDto }
  /** Opens the question that turns clipboard history on. */
  | { kind: 'clip-setup' }
  | { kind: 'pc'; command: PcCommand }
  /** A web search; without a site, on the search engine chosen in Settings. */
  | { kind: 'web'; words: string; site?: SearchSite; fromList?: boolean }
  /** Switches the query to another site. */
  | { kind: 'shortcut'; words: string; site: SearchSite }
  | QuickItem;

/** The optional tools. Those that are off, or not known yet, add nothing to the results. */
export interface LauncherTools extends QuickTools {
  /** Undefined until the settings are known. */
  clipboardHistory?: boolean;
  clips?: ClipDto[];
  pcCommands?: boolean;
  webSearch?: boolean;
  bookmarks?: BookmarkDto[];
  /** Files are still being searched, so it is too early to say that nothing matches. */
  filesPending?: boolean;
}

export interface LauncherGroup {
  label: string;
  items: LauncherItem[];
  /** Shown as a grid with this many columns instead of rows. */
  columns?: number;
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
 * - Words of workspaces, saved text and the quick tools: see `quickGroups`.
 * - "clip" lists what was copied, "pc" the PC commands and "yt cats" searches a site; these come
 *   first. The web is offered at the end, only when nothing on this PC really matches.
 * Only apps that can be opened and are not hidden are listed.
 */
export function buildLauncherGroups(
  query: string,
  apps: ApplicationDto[],
  history: LaunchHistoryEntryDto[],
  preferences: AppPreferenceDto[] = [],
  windows: OpenWindowDto[] = [],
  files: FileResultDto[] = [],
  tools: LauncherTools = {}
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

  const quick = quickGroups(query, tools);
  if (quick.only) return quick.only.items.length ? [quick.only] : [];

  const result = calculate(q);
  if (result !== null) {
    groups.push({ label: t('Calculator'), items: [{ kind: 'calculation', expression: query.trim(), result }] });
  }

  groups.push(...quick.first);

  const clipWords = clipQuery(q);
  if (clipWords !== null && tools.clipboardHistory) {
    const { today, earlier } = groupClipsByDay(filterClips(tools.clips ?? [], clipWords));
    if (today.length) groups.push({ label: t('Copied today'), items: today.map((clip) => ({ kind: 'clip', clip })) });
    if (earlier.length) groups.push({ label: t('Copied earlier'), items: earlier.map((clip) => ({ kind: 'clip', clip })) });
  }

  const pc = tools.pcCommands ? matchPcCommands(q) : { commands: [], exact: false };
  const pcGroup: LauncherGroup = {
    label: t('PC commands'),
    items: pc.commands.map((command) => ({ kind: 'pc', command })),
  };
  if (pc.exact) groups.push(pcGroup);

  const aliases = aliasMap(preferences);
  const matches = filterApplications(launchable, q, countLaunches(history), aliases).slice(
    0,
    MAX_APP_RESULTS
  );
  const openApps = groupByApp(windows);
  const appGroup: LauncherGroup = {
    label: t('Apps'),
    items: matches.flatMap((app, i): LauncherItem[] => {
      const open = openApps.get(app.id);
      if (!open) return [{ kind: 'app', app }];
      const item: LauncherItem = { kind: 'app', app, windows: open };
      // Only for the best match, so the list stays short.
      return i === 0 ? [item, { kind: 'app-again', app }] : [item];
    }),
  };
  // Fuzzy matches are returned only when no app matches directly, so the first one tells.
  const folded = foldText(q).replace(/\s+/g, ' ');
  const tier = matches.length ? matchApplication(matches[0], folded, aliases.get(matches[0].id))?.tier : undefined;
  const onlyGuesses = tier === MatchTier.Fuzzy;
  // "note" is the start of Notepad, but "ip" is only somewhere inside Snipping Tool.
  const isAppName = tier !== undefined && tier <= MatchTier.WordPrefix;
  if (!isAppName) groups.push(...quick.afterApps);
  if (matches.length && !onlyGuesses) groups.push(appGroup);
  if (isAppName) groups.push(...quick.afterApps);
  // After the apps: "clip" may be the start of an app's name.
  if (clipWords === '' && tools.clipboardHistory === false) {
    groups.push({ label: t('Clipboard history'), items: [{ kind: 'clip-setup' }] });
  }

  const shortcut = tools.webSearch ? parseShortcut(query, tools.sites?.map((s) => s.word)) : null;
  if (shortcut) {
    const { site } = shortcut;
    const words = shortcut.words.trim();
    if (words) groups.push({ label: site.name, items: [{ kind: 'web', words, site }] });
    groups.push({
      label: t('Other shortcuts'),
      items: SEARCH_SITES.filter((s) => s !== site).map((s) => ({ kind: 'shortcut', words, site: s })),
    });
  }

  const openWindows = matchWindows(q, windows);
  if (openWindows.length) {
    groups.push({ label: t('Open windows'), items: openWindows.map((window) => ({ kind: 'window', window })) });
  }

  if (pc.commands.length && !pc.exact) groups.push(pcGroup);

  const actions = LAUNCHER_ACTIONS.filter((a) =>
    `${t(a.label)} ${a.keywords} ${getLanguage() === 'fr' ? (FR_KEYWORDS[`action-${a.id}`] ?? '') : ''}`
      .toLowerCase()
      .split(/\s+/)
      .some((w) => w.startsWith(q))
  );
  if (actions.length) groups.push({ label: 'DeskPilot', items: actions.map((action) => ({ kind: 'action', action })) });

  const pages = matchSettingsPages(q);
  if (pages.length) groups.push({ label: t('Windows settings'), items: pages.map((page) => ({ kind: 'setting', page })) });

  const bookmarks = tools.bookmarks ?? [];
  const nothingReal = groups.length === 0 && files.length === 0 && bookmarks.length === 0;
  if (onlyGuesses) groups.push(appGroup);

  if (bookmarks.length) {
    groups.push({ label: t('Bookmarks'), items: bookmarks.map((bookmark) => ({ kind: 'bookmark', bookmark })) });
  }
  if (files.length) groups.push({ label: t('Files and folders'), items: files.map((file) => ({ kind: 'file', file })) });

  // Just "clip" is not something to search for.
  if (nothingReal && tools.webSearch && !tools.filesPending && clipWords !== '') {
    const words = query.trim();
    const sites = SEARCH_SITES.filter((s) => s.id === 'youtube' || s.id === 'maps');
    groups.push({
      label: t('Search the web'),
      items: [{ kind: 'web', words }, ...sites.map((site): LauncherItem => ({ kind: 'web', words, site, fromList: true }))],
    });
  }
  return groups;
}

/** Stable React key, and the ID shown as busy while an item opens. */
function itemKey(item: LauncherItem): string {
  switch (item.kind) {
    case 'app':
      return item.app.id;
    case 'app-again':
      return `again-${item.app.id}`;
    case 'window':
      return item.window.id;
    case 'setting':
      return `setting-${item.page.id}`;
    case 'file':
      return item.file.id;
    case 'bookmark':
      return item.bookmark.id;
    case 'action':
      return `action-${item.action.id}`;
    case 'calculation':
    case 'clip-setup':
      return item.kind;
    case 'clip':
      return item.clip.id;
    case 'pc':
      return `pc-${item.command.id}`;
    case 'web':
      return `web-${item.site?.id ?? 'main'}`;
    case 'shortcut':
      return `shortcut-${item.site.id}`;
    default:
      return quickItemKey(item);
  }
}

const TILE_ICONS = {
  action: 'm9 18 6-6-6-6',
  window: 'M3 5h18v14H3zM3 9h18',
  setting: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 5v4M7 15v4',
  file: 'M14 3H6v18h12V7zM14 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  bookmark: 'm12 4 2.4 5 5.6.8-4 3.9 1 5.5-5-2.7-5 2.7 1-5.5-4-3.9 5.6-.8z',
  clipboard: 'M9 4h6v3H9zM9 5H6v15h12V5h-3',
};

/** Clips are described by what they are. */
const CLIP_ICONS = {
  text: 'M5 6h14M5 12h14M5 18h9',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  code: 'm8 8-4 4 4 4M16 8l4 4-4 4',
  picture: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4',
};

/** A small version of the picture, the colour itself, or an icon. */
function ClipTile({ clip }: { clip: ClipDto }) {
  const [pixels, setPixels] = useState<Uint8ClampedArray<ArrayBuffer> | null>(null);
  const isPicture = clip.kind === 'picture';
  useEffect(() => {
    if (!isPicture) return;
    let active = true;
    deskpilotApi
      .getClipThumbnail(clip.id)
      .then((result) => active && setPixels(result))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [clip.id, isPicture]);
  if (clip.kind === 'color') {
    return <span className="launcher-tile launcher-tile--color" style={{ backgroundColor: clip.preview }} aria-hidden="true" />;
  }
  if (pixels) {
    return (
      <span className="launcher-tile launcher-tile--picture" aria-hidden="true">
        <PixelCanvas pixels={pixels} />
      </span>
    );
  }
  return <GlyphTile path={CLIP_ICONS[clip.kind]} />;
}

/** Icon, text and the Enter hint of each kind of row. */
function describeItem(
  item: Exclude<LauncherItem, { kind: 'layout' | 'emoji' }>,
  now: number,
  setLevel: (level: LevelId, percent: number) => void
): RowText {
  switch (item.kind) {
    case 'app':
      return {
        tile: <AppIcon applicationId={item.app.id} displayName={item.app.displayName} className="launcher-tile" />,
        name: item.app.displayName,
        tag: item.windows && t('Already open'),
        meta: item.windows ? openLabel(item.windows.length) : (item.app.publisher ?? t('Unknown publisher')),
        hint: item.windows && getWhenOpen() !== 'again' ? t('Switch ⏎') : t('Open ⏎'),
      };
    case 'app-again':
      return {
        tile: <AppIcon applicationId={item.app.id} displayName={item.app.displayName} className="launcher-tile" />,
        name: t('Open another window'),
        meta: item.app.displayName,
        hint: t('Ctrl ⏎'),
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
          <GlyphTile path={TILE_ICONS.window} />
        ),
        name: item.window.title,
        meta: item.window.appName ?? undefined,
        hint: t('Switch ⏎'),
      };
    case 'setting':
      return { tile: <GlyphTile path={TILE_ICONS.setting} />, name: t(item.page.label), hint: t('Open ⏎') };
    case 'file':
      return {
        tile: <GlyphTile path={item.file.isFolder ? TILE_ICONS.folder : TILE_ICONS.file} />,
        name: item.file.name,
        // The first part is a personal folder such as Documents, which has a local name.
        meta: `${item.file.folder.replace(/^[^›]+(?= ›|$)/, (root) => t(root))}${item.bytes ? `, ${formatSpace(item.bytes)}` : ''}`,
        hint: item.file.canOpen ? t('Open ⏎') : t('Show in folder ⏎'),
      };
    case 'bookmark':
      return { tile: <GlyphTile path={TILE_ICONS.bookmark} />, name: item.bookmark.name, meta: item.bookmark.place, hint: t('Open ⏎') };
    case 'action':
      return { tile: <GlyphTile path={TILE_ICONS.action} />, name: t(item.action.label), hint: t('Go ⏎') };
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
    case 'clip':
      return { tile: <ClipTile clip={item.clip} />, name: clipName(item.clip), meta: clipDetail(item.clip), hint: t('Paste ⏎') };
    case 'clip-setup':
      return {
        tile: <GlyphTile path={TILE_ICONS.clipboard} />,
        name: t('Remember what you copy?'),
        meta: t('Clipboard history is off'),
        hint: t('Open ⏎'),
      };
    case 'pc':
      return {
        tile: <GlyphTile path={item.command.icon} />,
        name: t(item.command.label),
        meta: item.command.confirm && t('Asks first'),
        hint: t('Run ⏎'),
      };
    case 'web': {
      const { site, words } = item;
      if (site && item.fromList) {
        return { tile: <GlyphTile path={site.icon} />, name: t('Search on {0}', site.name), meta: site.shortcut, hint: t('Search ⏎') };
      }
      return {
        tile: <GlyphTile path={site?.icon ?? GLOBE_ICON} />,
        name: site ? t('Search {0} for “{1}”', site.name, words) : t('Search for “{0}”', words),
        meta: t('Opens your browser'),
        hint: t('Search ⏎'),
      };
    }
    case 'shortcut':
      return { tile: <GlyphTile path={item.site.icon} />, name: item.site.shortcut, meta: item.site.name, hint: t('Use ⏎') };
    default:
      return describeQuickItem(item, now, setLevel);
  }
}

/** Icons of the actions menu. */
const ACTION_ICONS = {
  open: 'M7 17 17 7M9 7h8v8',
  admin: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  hide: 'M4 4l16 16M10 6a10 10 0 0 1 11 6 12 12 0 0 1-3 4M6 8a12 12 0 0 0-3 4 10 10 0 0 0 11 6',
  remove: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  edit: 'M4 20l1-5L16 4l4 4L9 19z',
};

/** The next selected index for an arrow key, moving by rows inside grids. */
export function moveSelection(groups: LauncherGroup[], index: number, key: 'up' | 'down'): number {
  const count = groups.reduce((sum, g) => sum + g.items.length, 0);
  if (!count) return 0;
  let start = 0;
  for (const { items, columns = 1 } of groups) {
    const end = start + items.length;
    if (index < end) {
      const column = (index - start) % columns;
      if (key === 'up') return index - columns >= start ? index - columns : (start - 1 + count) % count;
      if (index + columns < end) return index + columns;
      // The last row may be shorter than this one.
      return index - column + columns < end ? end - 1 : end % count;
    }
    start = end;
  }
  return 0;
}

/** Asked before something that can't be undone at once. */
interface Question {
  title: string;
  detail: string;
  label: string;
  run: () => void;
}

interface Notice {
  title: string;
  detail?: string;
  /** Something worked, instead of failing. */
  isGood?: boolean;
}

/** Index of a group's first item among all items. */
function groupStart(groups: LauncherGroup[], group: LauncherGroup): number {
  return groups.slice(0, groups.indexOf(group)).reduce((sum, g) => sum + g.items.length, 0);
}

function menuTitle(item: LauncherItem): string {
  if (item.kind === 'layout' || item.kind === 'emoji') return '';
  return describeItem(item, Date.now(), () => {}).name;
}

function hideLauncher() {
  void deskpilotApi.hideLauncher().catch(() => {});
}

/**
 * The quick launcher: a small borderless window opened with the global shortcut.
 * Type to search, arrows to move, Enter to open, Esc to close. Ctrl+Enter shows an app in
 * DeskPilot or a file in its folder; Ctrl+Shift+Enter starts an app as administrator. Tab lists
 * everything that can be done with the selected result.
 */
export function LauncherApp() {
  const language = useLanguage();
  const [query, setQuery] = useState('');
  const [apps, setApps] = useState<ApplicationDto[]>([]);
  const [history, setHistory] = useState<LaunchHistoryEntryDto[]>([]);
  const [preferences, setPreferences] = useState<AppPreferenceDto[]>([]);
  const [windows, setWindows] = useState<OpenWindowDto[]>([]);
  /** File results together with the query they belong to, so older answers are never shown. */
  const [files, setFiles] = useState<{ query: string; results: FileResultDto[]; bookmarks: BookmarkDto[] }>({ query: '', results: [], bookmarks: [] });
  /** Goes up when the file index was refreshed, to search again. */
  const [indexVersion, setIndexVersion] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState<ShortcutStatusDto | null>(null);
  const [settings, setSettings] = useState<SettingsDto | null>(null);
  const [clips, setClips] = useState<ClipDto[]>([]);
  /** What waits for an answer before it is done. */
  const [installs, setInstalls] = useState<InstallAnswer | null>(null);
  const [confirming, setConfirming] = useState<Question | null>(null);
  /** The question about clipboard history was opened from its row. */
  const [askingClipboard, setAskingClipboard] = useState(false);
  /** Enter was pressed before it was known that only the web can help. */
  const enterWaitingRef = useRef(false);
  const [saved, setSaved] = useState<LauncherItemsDto | null>(null);
  const [timers, setTimers] = useState<TimerDto[]>([]);
  const [previousWindow, setPreviousWindow] = useState<OpenWindowDto | null>(null);
  /** Read when first needed after opening. */
  const [levels, setLevels] = useState<LevelsDto>();
  const [facts, setFacts] = useState<PcFactsDto>();
  const [space, setSpace] = useState<DiskSpaceDto>();
  const [emoji, setEmoji] = useState<EmojiList>();
  const [now, setNow] = useState(() => Date.now());
  /** Selected action while the menu is open. */
  const [menuIndex, setMenuIndex] = useState<number | null>(null);
  /** The QR code was opened from its row. */
  const [qrOpen, setQrOpen] = useState(false);
  /** What is playing was opened from its row. */
  const [musicOpen, setMusicOpen] = useState(false);
  /** The preview covers the results. */
  const [isPreviewBig, setIsPreviewBig] = useState(false);
  /** The selection was moved since the last letter, so Space no longer belongs to the text. */
  const [isMoving, setIsMoving] = useState(false);
  const [tourIndex, setTourIndex] = useState(0);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  /** The workspace being opened. */
  const [takeoff, setTakeoffState] = useState<WorkspaceDto | null>(null);
  /** Apps that open take the focus, which must not close the launcher meanwhile. */
  const takeoffRef = useRef(false);
  const setTakeoff = useCallback((workspace: WorkspaceDto | null) => {
    takeoffRef.current = workspace !== null;
    setTakeoffState(workspace);
  }, []);
  const inputRef = useRef<HTMLInputElement>(null);
  const shownAtRef = useRef<number>(0);
  const hasGainedFocusRef = useRef<boolean>(false);
  /** Where the mouse was last seen on the screen; null until it is seen after opening. */
  const mouseRef = useRef<{ x: number; y: number } | null>(null);

  const applySettings = useCallback((s: SettingsDto) => {
    applyAppearance(s);
    applyLanguage(s.language);
    setSettings(s);
    // Forgotten here too as soon as history is turned off or cleared.
    if (!s.clipboardCount) setClips([]);
  }, []);

  const refresh = useCallback(async () => {
    setLevels(undefined);
    setFacts(undefined);
    setSpace(undefined);
    deskpilotApi
      .getLauncherItems()
      .then((i) => setSaved(i && Array.isArray(i.snippets) ? i : null))
      .catch(() => setSaved(null));
    deskpilotApi
      .listTimers()
      .then((l) => setTimers(Array.isArray(l) ? l : []))
      .catch(() => setTimers([]));
    deskpilotApi
      .getPreviousWindow()
      .then((w) => setPreviousWindow(w?.id ? w : null))
      .catch(() => setPreviousWindow(null));
    deskpilotApi
      .listClips()
      .then((c) => setClips(Array.isArray(c) ? c : []))
      .catch(() => setClips([]));
    deskpilotApi
      .listOpenWindows()
      .then((w) => setWindows(Array.isArray(w) ? w : []))
      .catch(() => setWindows([]));
    Promise.allSettled([deskpilotApi.refreshFileIndex(), deskpilotApi.refreshBookmarks()])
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
  }, [applySettings]);

  const reset = useCallback(() => {
    enterWaitingRef.current = false;
    mouseRef.current = null;
    setConfirming(null);
    setAskingClipboard(false);
    setQrOpen(false);
    setMusicOpen(false);
    setTakeoff(null);
    setMenuIndex(null);
    setIsPreviewBig(false);
    setIsMoving(false);
    forgetPasswords();
    setQuery('');
    setActiveIndex(0);
    setNotice(null);
    setBusyId(null);
    inputRef.current?.focus();
  }, [setTakeoff]);

  useEffect(() => {
    void refresh();
    reset();
    const offShown = onTauriEvent(LAUNCHER_SHOWN_EVENT, () => {
      shownAtRef.current = Date.now();
      hasGainedFocusRef.current = false;
      reset();
      void refresh();
    });
    const offTimers = onTauriEvent<TimerDto[]>(TIMERS_CHANGED_EVENT, setTimers);
    // Theme and language changes made in Settings apply to the launcher right away.
    const offSettings = onTauriEvent<SettingsDto>(SETTINGS_CHANGED_EVENT, applySettings);
    // Like other launchers, clicking anywhere else closes it.
    // Ignores transient blur events that occur during initial window creation or within
    // 400ms of being shown before the window has acquired active focus.
    const offFocus = onWindowFocusChange((focused) => {
      if (focused) {
        hasGainedFocusRef.current = true;
        inputRef.current?.focus();
      } else if (!takeoffRef.current) {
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
      offTimers();
      offFocus();
    };
  }, [refresh, reset, applySettings]);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      // Shown together, so nothing moves when the second answer arrives.
      void Promise.all([
        deskpilotApi.searchFiles(text).catch(() => []),
        deskpilotApi.searchBookmarks(text).catch(() => []),
      ]).then(([results, bookmarks]) => {
        const list = <T,>(value: T[]) => (Array.isArray(value) ? value : []);
        if (current) setFiles({ query: text, results: list(results), bookmarks: list(bookmarks) });
      });
    }, FILE_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, indexVersion]);

  const quickTools = settings?.quickTools ?? false;
  const wantsLevels = quickTools && !levels && needsLevels(query);
  useEffect(() => {
    if (!wantsLevels) return;
    deskpilotApi
      .getLevels()
      .then((l) => l && 'volume' in l && setLevels(l))
      .catch(() => setLevels({ volume: null, brightness: null }));
  }, [wantsLevels]);
  const wantsFacts = quickTools && !facts && needsFacts(query);
  useEffect(() => {
    if (!wantsFacts) return;
    deskpilotApi
      .getPcFacts()
      .then((f) => Array.isArray(f?.drives) && setFacts(f))
      .catch(() => {});
  }, [wantsFacts]);
  const wantsSpace = quickTools && !space && needsSpace(query);
  useEffect(() => {
    if (!wantsSpace) return;
    deskpilotApi
      .getDiskSpace()
      .then((s) => Array.isArray(s?.biggest) && setSpace(s))
      .catch((err) => setNotice({ title: t('This didn\'t work'), detail: IpcError.fromResponse(err).message }));
  }, [wantsSpace]);
  const appInstalls = settings?.appInstalls ?? false;
  const wantsInstalls = appInstalls && installQuery(query) !== null && installs?.query !== query.trim();
  useEffect(() => {
    if (!wantsInstalls) return;
    let isCurrent = true;
    const text = query.trim();
    const words = installQuery(text);
    // winget uses the internet, so it waits until the user stopped typing.
    const timer = setTimeout(() => {
      (words ? deskpilotApi.searchInstallable(words) : deskpilotApi.listAppUpdates())
        .then((apps) => ({ query: text, apps: Array.isArray(apps) ? apps : [] }))
        .catch((err) => ({ query: text, error: IpcError.fromResponse(err).message }))
        .then((answer) => isCurrent && setInstalls(answer));
    }, INSTALL_SEARCH_DELAY_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [wantsInstalls, query]);
  const wantsEmoji = quickTools && !emoji && emojiQuery(query) !== null;
  useEffect(() => {
    if (wantsEmoji) loadEmoji().then(setEmoji, () => {});
  }, [wantsEmoji]);
  // Counts down while timers are shown.
  const showsTimers = quickTools && (parseTimer(query) !== null || isFocusQuery(query));
  useEffect(() => {
    setNow(Date.now());
    if (!showsTimers) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [showsTimers]);

  const filesPending = query.trim().length >= 2 && files.query !== query.trim();
  const groups = useMemo(
    () =>
      buildLauncherGroups(query, apps, history, preferences, windows, filesPending ? [] : files.results, {
        clipboardHistory: settings?.clipboardHistory,
        clips,
        pcCommands: settings?.pcCommands,
        webSearch: settings?.webSearch,
        filesPending,
        workspaces: settings?.workspaces ? saved?.workspaces : undefined,
        snippets: saved?.snippets,
        notes: saved?.notes,
        sites: settings?.webSearch ? (saved?.sites ?? []) : undefined,
        reminders: saved?.reminders,
        conversions: settings?.conversions,
        quickTools,
        timers,
        previousWindow,
        levels,
        facts,
        space,
        installs: appInstalls ? installs : undefined,
        bookmarks: filesPending ? [] : files.bookmarks,
        emoji,
        now,
      }),
    // Group labels and search words depend on the language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, apps, history, preferences, windows, files, filesPending, clips, settings, language, saved, quickTools, timers, previousWindow, levels, facts, space, appInstalls, installs, emoji, now]
  );
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const safeIndex = flat.length ? Math.min(activeIndex, flat.length - 1) : 0;
  const site = settings?.webSearch ? parseShortcut(query, saved?.sites?.map((s) => s.word)) : null;
  // Asked directly when "clip" can mean nothing else on this PC.
  const askClipboard = askingClipboard || (flat.length === 1 && flat[0].kind === 'clip-setup' && !filesPending);

  // Shown directly when "qr" can mean nothing else on this PC.
  const qrItem = flat.find((i) => i.kind === 'qr');
  const showQr = qrItem !== undefined && (qrOpen || flat[0] === qrItem);
  const wantsLink = showQr && qrItem.text === '';
  useEffect(() => {
    if (!wantsLink) return;
    setCopiedLink(null);
    deskpilotApi
      .getCopiedLink()
      .then((link) => setCopiedLink(typeof link === 'string' ? link : ''))
      .catch(() => setCopiedLink(''));
  }, [wantsLink]);
  // "qr example.com" is meant as a link.
  const qrText = !showQr
    ? null
    : qrItem.text
      ? qrItem.text.replace(/^(?=[\w-]+(\.[\w-]+)*\.[a-z]{2,}(\/\S*)?$)/i, 'https://')
      : copiedLink;

  const musicItem = flat.find((i) => i.kind === 'music');
  const showMusic = musicItem !== undefined && (musicOpen || flat[0] === musicItem);
  const music = useMusic(showMusic);

  const changeQuery = (next: string) => {
    enterWaitingRef.current = false;
    setAskingClipboard(false);
    setQrOpen(false);
    setMusicOpen(false);
    setMenuIndex(null);
    setIsPreviewBig(false);
    setIsMoving(false);
    setQuery(next);
    setActiveIndex(0);
    setNotice(null);
  };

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

  const changeSaved = async (failure: string, request: () => Promise<LauncherItemsDto>) => {
    setNotice(null);
    try {
      setSaved(await request());
    } catch (err) {
      setNotice({ title: failure, detail: IpcError.fromResponse(err).message });
    }
  };

  const removeSaved = (id: string) =>
    void changeSaved(t('This couldn\'t be removed'), () => deskpilotApi.removeLauncherItem(id));

  const stopTimer = async (id: string) => {
    setNotice(null);
    try {
      setTimers(await deskpilotApi.removeTimer(id));
    } catch (err) {
      setNotice({ title: t('This timer couldn\'t be stopped'), detail: IpcError.fromResponse(err).message });
    }
  };

  /** Values still to be set, so that holding an arrow key never queues up slow requests. */
  const wantedLevelRef = useRef<Partial<Record<LevelId, number>>>({});
  const settingLevelRef = useRef(false);
  const applyLevel = async (level: LevelId, percent: number) => {
    wantedLevelRef.current[level] = percent;
    if (settingLevelRef.current) return;
    settingLevelRef.current = true;
    setNotice(null);
    try {
      for (;;) {
        const [next] = Object.entries(wantedLevelRef.current) as [LevelId, number][];
        if (!next) break;
        delete wantedLevelRef.current[next[0]];
        await deskpilotApi.setLevel(...next);
      }
    } catch (err) {
      wantedLevelRef.current = {};
      setNotice({ title: t('This couldn\'t be changed'), detail: IpcError.fromResponse(err).message });
    } finally {
      settingLevelRef.current = false;
    }
  };

  /** Changes a level right away and shows it as if it had been typed. */
  const changeLevel = (level: LevelId, percent: number) => {
    const value = Math.min(100, Math.max(0, percent));
    changeQuery(`${level === 'volume' ? 'volume' : t('brightness')} ${value}`);
    setLevels((old) => old && { ...old, [level]: value });
    void applyLevel(level, value);
  };

  const copyQr = () => {
    if (!qrText) return;
    copyQrPicture(qrText).then(
      () => {
        hideLauncher();
        reset();
      },
      () => setNotice({ title: t('The picture couldn\'t be copied') })
    );
  };

  const turnOnClipboard = async () => {
    if (busyId) return;
    setBusyId('clip-setup');
    setNotice(null);
    try {
      applySettings(await deskpilotApi.setClipboardHistory(true));
      setClips(await deskpilotApi.listClips());
      setAskingClipboard(false);
      setActiveIndex(0);
      inputRef.current?.focus();
    } catch (err) {
      setNotice({ title: t('Clipboard history couldn\'t be turned on'), detail: IpcError.fromResponse(err).message });
    } finally {
      setBusyId(null);
    }
  };

  const changeClip = async (failure: string, request: () => Promise<ClipDto[]>) => {
    if (busyId) return;
    setNotice(null);
    try {
      setClips(await request());
    } catch (err) {
      setNotice({ title: failure, detail: IpcError.fromResponse(err).message });
    }
  };

  const stopConfirming = () => {
    setConfirming(null);
    inputRef.current?.focus();
  };

  const runCommand = async (command: PcCommand, confirmed: boolean) => {
    await openWith(`pc-${command.id}`, t('This didn\'t work'), () => deskpilotApi.runPcCommand(command.id, confirmed));
    stopConfirming();
  };

  const ask = (question: Question) => {
    setNotice(null);
    setMenuIndex(null);
    setConfirming(question);
  };

  /** Frees space, then shows what is left. The launcher stays open. */
  const clean = async (done: string, request: () => Promise<unknown>) => {
    setBusyId('clean');
    try {
      await request();
      setNotice({ title: done, isGood: true });
    } catch (err) {
      setNotice({ title: t('This didn\'t work'), detail: IpcError.fromResponse(err).message });
    } finally {
      setBusyId(null);
      stopConfirming();
      setActiveIndex(0);
      setSpace(undefined);
      setIndexVersion((v) => v + 1);
    }
  };

  const askToRecycle = (files: FileResultDto[]) =>
    ask({
      title: files.length === 1 ? t('Move “{0}” to the Recycle Bin?', files[0].name) : t('Move {0} files to the Recycle Bin?', files.length),
      detail: t('You can get them back from the Recycle Bin until you empty it.'),
      label: t('Move to the Recycle Bin'),
      run: () =>
        void clean(t('Moved to the Recycle Bin.'), () => deskpilotApi.recycleFiles(files.map((f) => f.id), true)),
    });

  const askCommand = (command: PcCommand, { title, detail }: Confirmation, run = () => void runCommand(command, true)) =>
    ask({ title: t(title), detail: t(detail), label: t(command.label), run });

  // Any app of this PC will do for the first try; Notepad is the one everybody has.
  const tourApp = apps.find((a) => /^(notepad|bloc-notes)$/i.test(a.displayName))?.displayName;
  const steps = settings?.tourDone === false ? tourSteps(tourApp, settings.startWithWindows === true) : null;
  const tour = steps && { steps, index: Math.min(tourIndex, steps.length - 1) };
  const showTour = tour !== null && query === '';
  const nextTourStep = () => {
    changeQuery('');
    setTourIndex((i) => i + 1);
    inputRef.current?.focus();
  };
  const endTour = async (startWithWindows: boolean) => {
    setBusyId('tour');
    setNotice(null);
    try {
      if (startWithWindows) await deskpilotApi.setStartWithWindows(true);
      applySettings(await deskpilotApi.setTourDone(true));
      setTourIndex(0);
    } catch (err) {
      setNotice({ title: t('This didn\'t work'), detail: IpcError.fromResponse(err).message });
    } finally {
      setBusyId(null);
      inputRef.current?.focus();
    }
  };

  const activate = (item: LauncherItem | undefined, how: 'open' | 'details' | 'admin') => {
    if (!item || busyId) return;
    // What the tour asked for is done.
    if (tour && query.trim() === tour.steps[tour.index].word) setTourIndex(tour.index + 1);
    switch (item.kind) {
      case 'workspace':
        setNotice(null);
        setTakeoff(item.workspace);
        return;
      case 'snippet':
        void openWith(item.snippet.id, t('This couldn\'t be pasted'), () => deskpilotApi.pasteSnippet(item.snippet.id));
        return;
      case 'emoji':
        void openWith(itemKey(item), t('This couldn\'t be pasted'), () => deskpilotApi.pasteEmoji(item.emoji.char));
        return;
      case 'layout':
        void openWith(itemKey(item), t('This window couldn\'t be moved'), () =>
          deskpilotApi.moveWindow(item.window.id, item.layout.id)
        );
        return;
      case 'answer': {
        const { copy, isPrivate } = item.answer;
        if (isPrivate) void openWith(item.answer.id, t('This couldn\'t be copied'), () => deskpilotApi.copyPrivateText(copy));
        else if (copy) void copyResult(copy);
        return;
      }
      case 'timer-start': {
        const { seconds, label } = item;
        if (seconds) void openWith(item.kind, t('The timer didn\'t start'), () => deskpilotApi.startTimer(seconds, label));
        return;
      }
      case 'timer':
        return;
      case 'note-add':
        if (item.text) void openWith(item.kind, t('This note couldn\'t be saved'), () => deskpilotApi.addNote(item.text));
        return;
      case 'note':
        void copyResult(item.note.text);
        return;
      case 'level': {
        const { level, target } = item;
        if (target === undefined) hideLauncher();
        else void openWith(level, t('This couldn\'t be changed'), () => deskpilotApi.setLevel(level, target));
        return;
      }
      case 'qr':
        setQrOpen(true);
        return;
      case 'site':
        void openWith(item.site.id, t('Your browser couldn\'t be opened'), () => deskpilotApi.openSite(item.site.id, item.words));
        return;
      case 'site-new':
        showInDeskPilot('settings');
        return;
      case 'focus-start':
        void openWith(item.kind, t('The timer didn\'t start'), () => deskpilotApi.startTimer(item.seconds, item.label, true));
        return;
      case 'reminder-add': {
        const { text, dueAtMs, repeat } = item.reminder;
        if (!text || !dueAtMs) return;
        void openWith(item.kind, t('This reminder couldn\'t be saved'), () => deskpilotApi.addReminder(text, dueAtMs, repeat));
        return;
      }
      case 'reminder':
        return;
      case 'on-top':
        void openWith(item.kind, t('This couldn\'t be changed'), () =>
          deskpilotApi.setWindowOnTop(item.window.id, !item.window.onTop)
        );
        return;
      case 'screen':
        // The launcher has to be gone from the picture, so the backend hides it first.
        void openWith(itemKey(item), t('This didn\'t work'), () => deskpilotApi.startScreenTool(item.tool));
        return;
      case 'color':
        void copyResult(item.color);
        return;
      case 'install-note':
        return;
      case 'install': {
        const { apps: chosen, isUpdate } = item;
        const name = chosen.length > 1 ? t('{0} apps', chosen.length) : chosen[0].name;
        ask({
          title: isUpdate ? t('Update {0}?', name) : t('Install {0}?', name),
          detail: t('winget, from Microsoft, downloads it from its maker. By going on you accept its licence.'),
          label: isUpdate ? t('Update') : t('Install'),
          run: () => {
            setInstalls(null);
            void openWith(quickItemKey(item), t('This didn\'t work'), () =>
              deskpilotApi.installApps(chosen.map((a) => a.id), isUpdate, true)
            ).finally(stopConfirming);
          },
        });
        return;
      }
      case 'recycle-all':
        askToRecycle(item.files);
        return;
      case 'space': {
        const bin = PC_COMMANDS.find((c) => c.id === 'empty-bin');
        if (item.part === 'downloads') changeQuery(t('clean downloads'));
        else if (!item.count) setNotice({ title: t('There is nothing to delete here.'), isGood: true });
        else if (item.part === 'temporary') {
          ask({
            title: t('Delete {0} temporary files?', item.count),
            detail: t('Apps left them behind and didn’t change them for a week. They are deleted for good.'),
            label: t('Delete'),
            run: () => void clean(t('The temporary files are gone.'), () => deskpilotApi.deleteTemporaryFiles(true)),
          });
        } else if (bin?.confirm) {
          askCommand(bin, bin.confirm, () =>
            void clean(t('The Recycle Bin is empty.'), () => deskpilotApi.runPcCommand(bin.id, true))
          );
        }
        return;
      }
      case 'music':
        setMusicOpen(true);
        return;
      case 'music-control':
        void openWith(item.kind, t('This didn\'t work'), () => deskpilotApi.controlMusic(item.action));
        return;
    }
    if (item.kind === 'clip') {
      void openWith(item.clip.id, t('This couldn\'t be pasted'), () => deskpilotApi.pasteClip(item.clip.id));
      return;
    }
    if (item.kind === 'clip-setup') {
      setAskingClipboard(true);
      return;
    }
    if (item.kind === 'pc') {
      if (item.command.confirm) {
        askCommand(item.command, item.command.confirm);
      } else {
        void runCommand(item.command, false);
      }
      return;
    }
    if (item.kind === 'web') {
      void openWith(itemKey(item), t('Your browser couldn\'t be opened'), () =>
        deskpilotApi.searchWeb(item.site?.id ?? 'web', item.words)
      );
      return;
    }
    if (item.kind === 'shortcut') {
      changeQuery(`${item.site.shortcut} ${item.words}`);
      inputRef.current?.focus();
      return;
    }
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
    if (item.kind === 'bookmark') {
      void openWith(item.bookmark.id, t('Your browser couldn\'t be opened'), () => deskpilotApi.openBookmark(item.bookmark.id));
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
    if (item.kind === 'app-again') {
      void launch(app);
      return;
    }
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
    const window = getWhenOpen() === 'again' ? undefined : item.windows?.[0];
    if (!window) {
      void launch(app);
      return;
    }
    setBusyId(app.id);
    setNotice(null);
    deskpilotApi
      .switchToWindow(window.id)
      .then(() => {
        setBusyId(null);
        hideLauncher();
        reset();
      })
      // The window was just closed.
      .catch(() => launch(app));
  };

  /** What the menu offers for a result; empty when Enter is all there is. */
  const actionsFor = (item: LauncherItem | undefined): MenuAction[] => {
    if (!item) return [];
    const enter = t('Enter');
    const copyTo = (key: string, label: string, request: () => Promise<unknown>): MenuAction => ({
      id: `copy-${key}`,
      label,
      icon: ACTION_ICONS.copy,
      run: () => void openWith(itemKey(item), t('This couldn\'t be copied'), request),
    });
    const open = (label: string): MenuAction => ({
      id: 'open',
      label,
      icon: ACTION_ICONS.open,
      keys: [enter],
      run: () => activate(item, 'open'),
    });
    const edit: MenuAction = {
      id: 'edit',
      label: t('Edit in Settings'),
      icon: ACTION_ICONS.edit,
      run: () => showInDeskPilot('settings'),
    };
    const remove = (label: string, run: () => void): MenuAction => ({
      id: 'remove',
      label,
      icon: ACTION_ICONS.remove,
      keys: [t('Del')],
      run,
    });
    switch (item.kind) {
      case 'app': {
        const { app } = item;
        const isPinned = preferences.some((p) => p.applicationId === app.id && p.pinned);
        const change = async (request: Promise<AppPreferenceDto[]>, title: string, detail?: string) => {
          try {
            setPreferences(await request);
            setNotice({ title, detail, isGood: true });
          } catch (err) {
            setNotice({ title: t('This couldn\'t be changed'), detail: IpcError.fromResponse(err).message });
          }
        };
        const hasFile = canRunAsAdmin(app);
        return [
          open(item.windows && getWhenOpen() !== 'again' ? t('Switch to it') : t('Open')),
          ...(item.windows
            ? [
                {
                  id: 'again',
                  label: t('Open another window'),
                  icon: TILE_ICONS.window,
                  keys: ['Ctrl', enter],
                  run: () => activate({ kind: 'app-again', app }, 'open'),
                },
              ]
            : []),
          ...(hasFile
            ? [
                {
                  id: 'admin',
                  label: t('Run as administrator'),
                  icon: ACTION_ICONS.admin,
                  keys: ['Ctrl', t('Shift'), enter],
                  run: () => activate(item, 'admin'),
                },
                {
                  id: 'folder',
                  label: t('Show in its folder'),
                  icon: TILE_ICONS.folder,
                  run: () =>
                    void openWith(app.id, t('The folder couldn\'t be opened'), () => deskpilotApi.showAppInFolder(app.id)),
                },
                copyTo('path', t('Copy its path'), () => deskpilotApi.copyAppPath(app.id)),
              ]
            : []),
          {
            id: 'details',
            label: t('Show in DeskPilot'),
            icon: TILE_ICONS.window,
            keys: item.windows ? undefined : ['Ctrl', enter],
            run: () => activate(item, 'details'),
          },
          {
            id: 'pin',
            label: isPinned ? t('Unpin from Home') : t('Pin to Home'),
            icon: ACTION_ICONS.pin,
            run: () =>
              void change(
                deskpilotApi.setAppPinned(app.id, !isPinned),
                isPinned ? t('{0} is no longer pinned.', app.displayName) : t('{0} is pinned to Home.', app.displayName)
              ),
          },
          {
            id: 'hide',
            label: t('Hide from search'),
            icon: ACTION_ICONS.hide,
            run: () =>
              void change(
                deskpilotApi.setAppHidden(app.id, true),
                t('{0} is hidden.', app.displayName),
                t('You can bring it back in the Apps view of DeskPilot.')
              ),
          },
        ];
      }
      case 'file': {
        const { file } = item;
        return [
          ...(file.canOpen ? [open(t('Open'))] : []),
          {
            id: 'folder',
            label: t('Show in its folder'),
            icon: TILE_ICONS.folder,
            keys: file.canOpen ? ['Ctrl', enter] : [enter],
            run: () => activate(item, 'details'),
          },
          copyTo('file', file.isFolder ? t('Copy the folder') : t('Copy the file'), () => deskpilotApi.copyFile(file.id)),
          copyTo('path', t('Copy its path'), () => deskpilotApi.copyFilePath(file.id)),
          ...(item.bytes ? [remove(t('Move to the Recycle Bin'), () => askToRecycle([file]))] : []),
        ];
      }
      case 'clip': {
        const { clip } = item;
        return [
          open(t('Paste')),
          copyTo('clip', t('Copy'), () => deskpilotApi.copyClip(clip.id)),
          {
            id: 'keep',
            label: clip.kept ? t('Stop keeping') : t('Keep'),
            icon: ACTION_ICONS.pin,
            keys: ['Ctrl', 'P'],
            run: () => void changeClip(t('This couldn\'t be kept'), () => deskpilotApi.setClipKept(clip.id, !clip.kept)),
          },
          remove(t('Remove'), () =>
            void changeClip(t('This couldn\'t be removed'), () => deskpilotApi.removeClip(clip.id))
          ),
        ];
      }
      case 'snippet':
        return [open(t('Paste')), copyTo('text', t('Copy'), () => deskpilotApi.copySnippet(item.snippet.id)), edit];
      case 'workspace':
        return [open(t('Open all')), edit];
      case 'site':
        return [open(t('Open')), edit];
      case 'reminder':
        return [remove(t('Remove'), () => removeSaved(item.reminder.id))];
      case 'note':
        return [
          open(t('Copy')),
          remove(t('Remove'), () => removeSaved(item.note.id)),
        ];
      case 'timer':
        return [remove(t('Stop timer'), () => void stopTimer(item.timer.id))];
      default:
        return [];
    }
  };

  const closeTakeoff = () => {
    setTakeoff(null);
    hideLauncher();
    reset();
  };

  const onMenuKeyDown = (e: React.KeyboardEvent, actions: MenuAction[], index: number) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) setMenuIndex((index + step + actions.length) % actions.length);
    else if (e.key === 'Enter') {
      if (!e.repeat) actions[index].run();
    } else if (e.key === 'Escape' || e.key === 'Tab') setMenuIndex(null);
    else return;
    e.preventDefault();
  };

  const onKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    const current = flat[safeIndex];
    const { selectionStart, selectionEnd, value } = e.currentTarget;
    const inGrid = current?.kind === 'layout' || current?.kind === 'emoji';
    if (preview && isPreviewBig && (e.key === 'Escape' || e.key === ' ')) {
      e.preventDefault();
      setIsPreviewBig(false);
      return;
    }
    if (preview && isMoving && e.key === ' ' && !e.ctrlKey) {
      e.preventDefault();
      setIsPreviewBig(true);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !hasPanel && !menu) setIsMoving(true);
    if (showTour && ['Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) {
      // Tab goes on to the buttons.
      if (e.key === 'Tab') return;
      e.preventDefault();
      const { word } = tour.steps[tour.index];
      if (e.key === 'Enter' && !e.repeat && word) changeQuery(word);
    } else if (takeoff) {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.preventDefault();
      if (e.key === 'Escape') closeTakeoff();
    } else if (menu && menuIndex !== null) {
      onMenuKeyDown(e, menu, Math.min(menuIndex, menu.length - 1));
    } else if (showMusic && ['ArrowLeft', 'ArrowRight', ' ', 'Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) {
      e.preventDefault();
      if (e.key === ' ' || e.key === 'Enter') {
        if (!e.repeat) music.control('play-pause');
      } else if (e.key === 'ArrowLeft') music.control('previous');
      else if (e.key === 'ArrowRight') music.control('next');
    } else if (showQr && e.key !== 'Escape') {
      if (e.key.toLowerCase() === 'c' && e.ctrlKey && selectionStart === selectionEnd) {
        e.preventDefault();
        copyQr();
      } else if (['Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) {
        e.preventDefault();
      }
    } else if (e.key === 'Tab' && !askClipboard) {
      e.preventDefault();
      if (!busyId && actionsFor(current).length) {
        setNotice(null);
        setMenuIndex(0);
      }
    } else if (e.key === 'Delete' && current?.kind === 'file' && current.bytes && selectionStart === value.length) {
      e.preventDefault();
      askToRecycle([current.file]);
    } else if (e.key === 'Delete' && current?.kind === 'timer' && selectionStart === value.length) {
      e.preventDefault();
      void stopTimer(current.timer.id);
    } else if (e.key === 'Delete' && (current?.kind === 'note' || current?.kind === 'reminder') && selectionStart === value.length) {
      e.preventDefault();
      removeSaved(current.kind === 'note' ? current.note.id : current.reminder.id);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && inGrid) {
      e.preventDefault();
      const next = safeIndex + (e.key === 'ArrowLeft' ? -1 : 1);
      if (flat[next]?.kind === current.kind) setActiveIndex(next);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && current?.kind === 'level') {
      e.preventDefault();
      const from = current.target ?? current.value;
      // To the next multiple of five.
      if (typeof current.value === 'number' && typeof from === 'number') {
        changeLevel(current.level, e.key === 'ArrowLeft' ? Math.ceil(from / 5) * 5 - 5 : Math.floor(from / 5) * 5 + 5);
      }
    } else if (e.key === 'Enter' && askClipboard) {
      e.preventDefault();
      if (!e.repeat) void turnOnClipboard();
    } else if (e.key === 'Backspace' && site && selectionEnd === 0) {
      // Removes the site chip, as if it were a letter.
      e.preventDefault();
      changeQuery(value ? value : site.site.shortcut);
    } else if (e.key.toLowerCase() === 'p' && e.ctrlKey && current?.kind === 'clip') {
      e.preventDefault();
      const { clip } = current;
      void changeClip(t('This couldn\'t be kept'), () => deskpilotApi.setClipKept(clip.id, !clip.kept));
    } else if (e.key === 'Delete' && current?.kind === 'clip' && selectionStart === value.length) {
      e.preventDefault();
      void changeClip(t('This couldn\'t be removed'), () => deskpilotApi.removeClip(current.clip.id));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(moveSelection(groups, safeIndex, 'down'));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(moveSelection(groups, safeIndex, 'up'));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!current && filesPending) enterWaitingRef.current = true;
      const wantsAgain = e.ctrlKey && !e.shiftKey && !notice && current?.kind === 'app' && current.windows;
      if (wantsAgain) activate({ kind: 'app-again', app: current.app }, 'open');
      else activate(current, e.ctrlKey ? (e.shiftKey ? 'admin' : 'details') : 'open');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (query) {
        changeQuery('');
      } else {
        hideLauncher();
      }
    }
  };

  useEffect(() => {
    if (filesPending || !enterWaitingRef.current) return;
    enterWaitingRef.current = false;
    if (flat[0]?.kind === 'web') activate(flat[0], 'open');
    // Runs once, when the answer about files arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesPending]);

  // Keep the selected row visible when moving with the arrow keys.
  useEffect(() => {
    const el = document.getElementById(`launcher-item-${safeIndex}`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [safeIndex]);

  const selected = flat[safeIndex];
  const asking = confirming !== null || askClipboard;
  const hasPanel = asking || showQr || showMusic || showTour || takeoff !== null;
  // An action that changes the list, such as Hide, closes the menu.
  const menu =
    menuIndex !== null && selected && !hasPanel
      ? actionsFor(selected).map((action) => ({
          ...action,
          run: () => {
            setMenuIndex(null);
            inputRef.current?.focus();
            action.run();
          },
        }))
      : null;
  const preview = settings?.filePreviews && !hasPanel && selected?.kind === 'file' && !selected.file.isFolder ? selected.file : null;
  const selectedEmoji = selected?.kind === 'emoji' ? selected.emoji.name : null;
  const emptyText = clipQuery(query) === '' && settings?.clipboardHistory && clips.length === 0
    ? t('Nothing copied yet. Copy something and it shows up here.')
    : wantsSpace
      ? t('Looking through your files…')
      : groups.length === 0 && !wantsEmoji && !wantsFacts && !(filesPending && settings?.webSearch)
      ? t('Nothing matches “{0}”.', query)
      : null;
  const activeId = menu?.length
    ? `launcher-menu-${Math.min(menuIndex ?? 0, menu.length - 1)}`
    : flat.length && !hasPanel
      ? `launcher-item-${safeIndex}`
      : undefined;

  return (
    <div className="launcher" role="dialog" aria-label={t('DeskPilot quick launcher')}>
      <div className="launcher-search">
        <svg className="launcher-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <line x1="20" y1="20" x2="16.5" y2="16.5" />
        </svg>
        {site && <span className="launcher-chip">{site.site.name}</span>}
        <input
          ref={inputRef}
          className="launcher-input"
          type="text"
          role="combobox"
          aria-label={t('Search apps, windows, files and settings')}
          aria-expanded={flat.length > 0 && !hasPanel}
          aria-controls={menu?.length ? 'launcher-menu' : 'launcher-results'}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          placeholder={site ? t('What are you looking for?') : t('Search apps, files, windows and settings')}
          value={site ? site.words : query}
          readOnly={confirming !== null || takeoff !== null}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => changeQuery(site ? `${site.site.shortcut} ${e.target.value}` : e.target.value)}
          onKeyDown={confirming ? undefined : onKeyDown}
        />
      </div>

      {notice && (
        <div
          className={`launcher-notice ${notice.isGood ? 'launcher-notice--good' : 'launcher-notice--error'}`}
          role={notice.isGood ? 'status' : 'alert'}
        >
          <strong>{notice.title}</strong>
          {notice.detail && <span>{notice.detail}</span>}
        </div>
      )}

      {tour && !showTour && !takeoff && !confirming && (
        <div className="launcher-tour-bar">
          <span>{t('That’s it! Press Enter to try it, or go on with the tour.')}</span>
          <button type="button" onClick={nextTourStep}>
            {t('Next')}
          </button>
        </div>
      )}

      {showTour ? (
        <TourPanel
          {...tour}
          busy={busyId !== null}
          onNext={nextTourStep}
          onSkip={() => void endTour(false)}
          onStartWithWindows={() => void endTour(true)}
        />
      ) : takeoff ? (
        <TakeoffPanel workspace={takeoff} onLanded={closeTakeoff} onStop={closeTakeoff} />
      ) : showMusic ? (
        <MusicPanel {...music} />
      ) : showQr ? (
        <QrPanel text={qrText} isCopiedLink={wantsLink} />
      ) : confirming ? (
        <AskPanel
          title={confirming.title}
          detail={confirming.detail}
          primary={{ label: t('Cancel'), onClick: stopConfirming }}
          secondary={{ label: confirming.label, onClick: confirming.run }}
          onCancel={stopConfirming}
          busy={busyId !== null}
        />
      ) : askClipboard ? (
        <AskPanel
          title={t('Remember what you copy?')}
          detail={t('DeskPilot can keep the last 50 things you copy, so you can find and paste them again.')}
          points={[
            t('Everything stays on this PC.'),
            t('It\'s forgotten when you quit DeskPilot, except what you keep.'),
            t('Passwords are skipped when your password manager marks them.'),
          ]}
          primary={{ label: t('Turn on'), onClick: () => void turnOnClipboard() }}
          secondary={{
            label: t('Not now'),
            onClick: () => {
              changeQuery('');
              inputRef.current?.focus();
            },
          }}
          busy={busyId !== null}
        />
      ) : (
      <div className={`launcher-body ${preview ? 'with-preview' : ''}`}>
      <ul id="launcher-results" className="launcher-results" role="listbox" aria-label={t('Results')}>
        {emptyText && (
          <li className="launcher-empty" role="presentation">
            {emptyText}
          </li>
        )}
        {groups.map((group) => {
          const start = groupStart(groups, group);
          return (
            <li key={group.label} role="presentation">
              <div className="launcher-group" role="presentation">
                {group.label}
              </div>
              <ul
                role="presentation"
                className={group.columns ? 'launcher-grid' : 'launcher-group-items'}
                style={group.columns ? { gridTemplateColumns: `repeat(${group.columns}, minmax(0, 1fr))` } : undefined}
              >
                {group.items.map((item, offset) => {
                  const index = start + offset;
                  const isSelected = index === safeIndex;
                  const key = itemKey(item);
                  const inGrid = item.kind === 'layout' || item.kind === 'emoji';
                  const props = {
                    id: `launcher-item-${index}`,
                    role: 'option',
                    'aria-selected': isSelected,
                    className: `${inGrid ? `launcher-${item.kind}` : 'launcher-item'} ${isSelected ? 'selected' : ''}`,
                    // A row that appears under a mouse at rest also gets this event, and must
                    // not take the selection from the first result.
                    onMouseMove: (e: React.MouseEvent) => {
                      const last = mouseRef.current;
                      mouseRef.current = { x: e.screenX, y: e.screenY };
                      if (!last || (last.x === e.screenX && last.y === e.screenY)) return;
                      if (menu || index === safeIndex) return;
                      setActiveIndex(index);
                    },
                    onClick: () => (menu ? setMenuIndex(null) : activate(item, 'open')),
                  };
                  if (item.kind === 'emoji') {
                    return (
                      <li key={key} {...props} aria-label={item.emoji.name}>
                        {item.emoji.char}
                      </li>
                    );
                  }
                  if (item.kind === 'layout') {
                    return (
                      <li key={key} {...props}>
                        <span className="launcher-screen" aria-hidden="true">
                          <span style={{ inset: item.layout.inset }} />
                        </span>
                        {t(item.layout.label)}
                      </li>
                    );
                  }
                  const { tile, name, tag, meta, hint, content } = describeItem(item, now, changeLevel);
                  return (
                    <li key={key} {...props}>
                      {tile}
                      {content ?? (
                        <>
                          <span className="launcher-item-text">
                            <span className="launcher-item-name">
                              {name}
                              {tag && <span className="open-tag">{tag}</span>}
                            </span>
                            {meta && <span className="launcher-item-meta">{meta}</span>}
                          </span>
                          <span className="launcher-item-hint">{busyId === key ? t('Opening…') : menu ? null : hint}</span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
        {selectedEmoji && (
          <li className="launcher-emoji-name" role="presentation">
            {selectedEmoji.charAt(0).toUpperCase() + selectedEmoji.slice(1)}
          </li>
        )}
      </ul>
      {preview && <PreviewPane file={preview} isBig={isPreviewBig} onToggleBig={() => setIsPreviewBig((big) => !big)} />}
      </div>
      )}
      {menu && menu.length > 0 && selected && (
        <ActionsMenu
          title={menuTitle(selected)}
          actions={menu}
          activeIndex={Math.min(menuIndex ?? 0, menu.length - 1)}
          onMove={setMenuIndex}
        />
      )}

      <div className="launcher-footer">
        {shortcut && !shortcut.registered ? (
          <span className="launcher-shortcut-warning" role="status">
            {shortcut.message && translateMessage(shortcut.message)}
          </span>
        ) : asking ? (
          <span className="launcher-footer-keys">
            {confirming ? <><kbd>{t('Tab')}</kbd> {t('Choose')}</> : <><kbd>{t('Enter')}</kbd> {t('Turn on')}</>}
          </span>
        ) : showTour ? (
          tour.steps[tour.index].word && (
            <span className="launcher-footer-keys">
              <kbd>{t('Enter')}</kbd> {t('Try it')}
            </span>
          )
        ) : showMusic ? (
          <>
            <span className="launcher-footer-keys">
              <kbd>←</kbd> <kbd>→</kbd> {t('Change song')}
            </span>
            <span className="launcher-footer-keys">
              <kbd>{t('Space')}</kbd> {music.music?.playing ? t('Pause') : t('Play')}
            </span>
          </>
        ) : showQr ? (
          qrText && (
            <span className="launcher-footer-keys">
              <kbd>Ctrl</kbd> <kbd>C</kbd> {t('Copy picture')}
            </span>
          )
        ) : takeoff ? null : !menu && (selected?.kind === 'layout' || selected?.kind === 'emoji' || selected?.kind === 'level') ? (
          <span className="launcher-footer-keys">
            <kbd>←</kbd> <kbd>→</kbd>{' '}{selected.kind === 'level' ? t('Change') : t('Choose')}
          </span>
        ) : (
          <span className="launcher-footer-keys">
            <kbd>↑</kbd> <kbd>↓</kbd>{' '}{t('Move')}
          </span>
        )}
        {menu && (
          <span className="launcher-footer-keys">
            <kbd>{t('Enter')}</kbd> {t('Choose')}
          </span>
        )}
        {!hasPanel && !menu && selected?.kind === 'file' && selected.bytes && (
          <span className="launcher-footer-keys">
            <kbd>{t('Del')}</kbd> {t('Move to the Recycle Bin')}
          </span>
        )}
        {!hasPanel && !menu && (selected?.kind === 'timer' || selected?.kind === 'note' || selected?.kind === 'reminder') && (
          <span className="launcher-footer-keys">
            <kbd>{t('Del')}</kbd> {selected.kind === 'timer' ? t('Stop timer') : t('Remove')}
          </span>
        )}
        {!hasPanel && !menu && selected?.kind === 'clip' && (
          <>
            <span className="launcher-footer-keys">
              <kbd>Ctrl</kbd> <kbd>P</kbd> {selected.clip.kept ? t('Stop keeping') : t('Keep')}
            </span>
            <span className="launcher-footer-keys">
              <kbd>{t('Del')}</kbd> {t('Remove')}
            </span>
          </>
        )}
        {preview && !menu && isMoving && (
          <span className="launcher-footer-keys">
            <kbd>{t('Space')}</kbd> {isPreviewBig ? t('Smaller') : t('Bigger')}
          </span>
        )}
        {!hasPanel && !menu && actionsFor(selected).length > 0 && (
          <span className="launcher-footer-keys">
            <kbd>{t('Tab')}</kbd> {t('Actions')}
          </span>
        )}
        <span className="launcher-footer-keys">
          <kbd>{t('Esc')}</kbd>{' '}{confirming ? t('Cancel') : takeoff ? t('Stop') : menu ? t('Back') : t('Close')}
        </span>
      </div>
    </div>
  );
}
