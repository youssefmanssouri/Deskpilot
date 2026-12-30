/**
 * The rows of workspaces, saved text, conversions and the quick tools, and the words that show
 * them. Pure: what the PC knows (levels, timers, the window to move) is passed in.
 */
import { pickedColors } from '../lib/pickedColors';
import { foldText } from '../components/appSearch';
import type {
  DiskSpaceDto,
  LevelId,
  LevelsDto,
  MusicAction,
  NoteDto,
  OpenWindowDto,
  PcFactsDto,
  ReminderDto,
  SiteDto,
  ScreenTool,
  SizedFileDto,
  SnippetDto,
  WingetAppDto,
  TimerDto,
  WorkspaceDto,
} from '../lib/ipc';
import { formatLocale, getLanguage, localizeQuantity, t } from '../lib/i18n';
import { convert } from './convert';
import { emojiQuery, searchEmoji, type Emoji, type EmojiList } from './emoji';
import type { LauncherGroup } from './LauncherApp';
import { parseReminder, type ReminderQuery } from './reminders';
import { dateAnswer, passwordOf, passwordQuery, worldClock } from './timeTools';
import { formatDuration, parseTimer } from './timers';
import { SETTINGS_PAGES } from './settingsPages';
import { matchLayouts, type WindowLayout } from './windowLayouts';

/** An answer that Enter copies. */
export interface Answer {
  id: string;
  icon: string;
  name: string;
  meta: string;
  copy: string;
  /** Copied so that clipboard histories don't remember it. */
  isPrivate?: boolean;
}

export type QuickItem =
  | { kind: 'workspace'; workspace: WorkspaceDto }
  | { kind: 'snippet'; snippet: SnippetDto }
  | { kind: 'answer'; answer: Answer }
  | { kind: 'layout'; layout: WindowLayout; window: OpenWindowDto }
  | { kind: 'emoji'; emoji: Emoji }
  /** `seconds` is null for the row that explains how to start one. */
  | { kind: 'timer-start'; seconds: number | null; label: string }
  | { kind: 'timer'; timer: TimerDto }
  | { kind: 'note-add'; text: string }
  | { kind: 'note'; note: NoteDto }
  /** `value` is undefined until it was read; `target` is the value typed, if any. */
  | { kind: 'level'; level: LevelId; value: number | null | undefined; target?: number }
  /** Shows a QR code: of `text`, or of the copied link when it is empty. */
  | { kind: 'qr'; text: string }
  /** A saved website; `words` are typed after its word. */
  | { kind: 'site'; site: SiteDto; words: string }
  | { kind: 'site-new' }
  | { kind: 'focus-start'; seconds: number; label: string }
  /** Without a time, the row explains how to write one. */
  | { kind: 'reminder-add'; reminder: ReminderQuery }
  | { kind: 'reminder'; reminder: ReminderDto }
  | { kind: 'on-top'; window: OpenWindowDto }
  /** Shows what is playing. */
  | { kind: 'music' }
  | { kind: 'music-control'; action: MusicAction }
  /** Something that can be freed; `share` is its part of the biggest one. */
  | { kind: 'space'; part: SpacePart; bytes: number; count: number; share: number }
  /** Works on a copy of the screen. */
  | { kind: 'screen'; tool: ScreenTool }
  /** A colour picked before. */
  | { kind: 'color'; color: string }
  /** Installs or updates apps with winget. */
  | { kind: 'install'; apps: WingetAppDto[]; isUpdate: boolean }
  /** Says what winget is doing, or why it couldn't. */
  | { kind: 'install-note'; text: string }
  /** Moves all old downloads to the Recycle Bin. */
  | { kind: 'recycle-all'; files: SizedFileDto[] };

export type SpacePart = 'recycle-bin' | 'downloads' | 'temporary';

/** What winget answered to `query`. */
export interface InstallAnswer {
  query: string;
  apps?: WingetAppDto[];
  error?: string;
}

export interface QuickTools {
  /** Undefined while installing by typing is off; null until winget answered. */
  installs?: InstallAnswer | null;
  workspaces?: WorkspaceDto[];
  snippets?: SnippetDto[];
  conversions?: boolean;
  quickTools?: boolean;
  notes?: NoteDto[];
  /** Undefined while web search is off. */
  sites?: SiteDto[];
  reminders?: ReminderDto[];
  timers?: TimerDto[];
  /** The window the user came from. */
  previousWindow?: OpenWindowDto | null;
  /** Undefined until they were read. */
  levels?: LevelsDto;
  facts?: PcFactsDto;
  space?: DiskSpaceDto;
  emoji?: EmojiList;
  now?: number;
}

const MAX_NOTES = 20;
const MAX_PARTIAL = 3;
const MAX_REMINDERS = 20;
const FOCUS_SECONDS = 25 * 60;
const SITE_WORDS = ['shortcut', 'shortcuts', 'website', 'websites', 'sites', 'raccourci', 'raccourcis', 'sites web'];
const ON_TOP_WORDS = ['on top', 'always on top', 'keep on top', 'pin window', 'au dessus', 'toujours au dessus', 'premier plan', 'au premier plan', 'toujours visible'];
const SCREEN_WORDS: Record<ScreenTool, string[]> = {
  screenshot: ['screenshot', 'screen shot', 'capture', 'screen capture', 'snip', 'capture d’ecran', "capture d'ecran", 'capture ecran'],
  color: ['color', 'colour', 'colors', 'colours', 'color picker', 'colour picker', 'pick color', 'pick colour', 'couleur', 'couleurs', 'pipette'],
  text: ['copy text', 'text from screen', 'copy text from screen', 'ocr', 'read text', 'copier texte', 'copier le texte', 'texte ecran', 'lire texte'],
};
const MUSIC_WORDS: Record<MusicAction | 'show', string[]> = {
  show: ['music', 'musique', 'song', 'now playing', 'chanson', 'morceau'],
  'play-pause': ['pause', 'play', 'resume', 'play music', 'pause music', 'lecture', 'reprendre', 'pause musique'],
  next: ['next', 'next song', 'next track', 'skip', 'suivant', 'suivante', 'chanson suivante', 'morceau suivant'],
  previous: ['previous', 'previous song', 'previous track', 'precedent', 'precedente', 'chanson precedente', 'morceau precedent'],
};

export const QUICK_ICONS = {
  convert: 'M5 9h13l-3-3M19 15H6l3 3',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
  key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12l8-8M16 7l3 3',
  battery: 'M3 8h15v8H3zM21 11v2M6 11v2M9 11v2',
  drive: 'M4 5h16v14H4zM4 14h16M16 16.5h1',
  network: 'M4 10a12 12 0 0 1 16 0M7 13.5a7 7 0 0 1 10 0M12 18h.01',
};

/** The query is the word or name of an item, or the start of one. */
function byWord<T extends { word: string; name: string }>(list: T[], q: string): { exact: T[]; partial: T[] } {
  const exact = list.filter((i) => i.word === q || foldText(i.name) === q);
  const partial = list
    .filter((i) => !exact.includes(i))
    .filter((i) => i.word.startsWith(q) || ` ${foldText(i.name)}`.includes(` ${q}`))
    .slice(0, MAX_PARTIAL);
  return { exact, partial };
}

/** The volume or brightness asked for, as in "volume 40". */
function levelQuery(q: string): { level: LevelId; target?: number } | null {
  const match = /^(volume|vol|son|brightness|luminosite)(?:\s+(\d{1,3})\s*%?)?$/.exec(q);
  if (!match) return null;
  const level = /^(volume|vol|son)$/.test(match[1]) ? 'volume' : 'brightness';
  return { level, target: match[2] ? Math.min(100, Number(match[2])) : undefined };
}

const FACT_WORDS: Record<'battery' | 'space' | 'ip', string[]> = {
  battery: ['battery', 'batterie'],
  space: ['space', 'disk space', 'free space', 'espace', 'espace disque'],
  ip: ['ip', 'ip address', 'adresse ip', 'my ip', 'mon ip'],
};

/** Whether the answer needs something that takes a moment to read. */
export function needsLevels(query: string): boolean {
  return levelQuery(foldText(query.trim())) !== null;
}

export function needsFacts(query: string): boolean {
  return factQuery(foldText(query.trim())) !== null;
}

function factQuery(q: string): keyof typeof FACT_WORDS | null {
  const keys = Object.keys(FACT_WORDS) as (keyof typeof FACT_WORDS)[];
  return keys.find((key) => FACT_WORDS[key].includes(q)) ?? null;
}

const CLEAN_WORDS = ['clean', 'clean up', 'cleanup', 'clean disk', 'free up space', 'nettoyer', 'nettoyage', 'faire de la place', 'liberer de l’espace', "liberer de l'espace"];
const DOWNLOADS_WORDS = ['clean downloads', 'old downloads', 'nettoyer telechargements', 'anciens telechargements'];

const UPDATE_WORDS = ['update', 'updates', 'update apps', 'app updates', 'upgrade', 'mise a jour', 'mises a jour', 'mettre a jour'];

/** The app to install, '' for updates, or null for other queries. */
export function installQuery(query: string): string | null {
  const words = /^(?:install|installer)\s+(\S.+)$/i.exec(query.trim())?.[1];
  return words ?? (UPDATE_WORDS.includes(foldText(query.trim()).replace(/\s+/g, ' ')) ? '' : null);
}

function installGroup(query: string, answer: InstallAnswer | null): LauncherGroup | null {
  const words = installQuery(query);
  if (words === null) return null;
  const isUpdate = words === '';
  const label = isUpdate ? t('Update') : t('Install an app');
  const note = (text: string): LauncherGroup => ({ label, items: [{ kind: 'install-note', text }] });
  if (answer?.query !== query.trim()) return note(isUpdate ? t('Asking winget for updates…') : t('Asking winget for “{0}”…', words));
  if (answer.error) return note(answer.error);
  const apps = answer.apps ?? [];
  if (!apps.length) return note(isUpdate ? t('All your apps are up to date.') : t('winget doesn’t know “{0}”.', words));
  const items: QuickItem[] = apps.map((app) => ({ kind: 'install', apps: [app], isUpdate }));
  return { label, items: apps.length > 1 && isUpdate ? [{ kind: 'install', apps, isUpdate }, ...items] : items };
}

export function needsSpace(query: string): boolean {
  const q = foldText(query.trim()).replace(/\s+/g, ' ');
  return CLEAN_WORDS.includes(q) || DOWNLOADS_WORDS.includes(q);
}

const sumBytes = (files: SizedFileDto[]) => files.reduce((sum, f) => sum + f.bytes, 0);

function spaceGroups(space: DiskSpaceDto, onlyDownloads: boolean): LauncherGroup[] {
  const { recycleBin, temporary, oldDownloads, biggest } = space;
  const fileRow = (file: SizedFileDto) => ({ kind: 'file' as const, file, bytes: file.bytes });
  if (onlyDownloads) {
    return [
      {
        label: t('Not changed for 3 months'),
        items: oldDownloads.length ? [{ kind: 'recycle-all', files: oldDownloads }, ...oldDownloads.map(fileRow)] : [],
      },
    ];
  }
  const parts = [
    { part: 'recycle-bin' as const, ...recycleBin },
    { part: 'downloads' as const, bytes: sumBytes(oldDownloads), count: oldDownloads.length },
    { part: 'temporary' as const, ...temporary },
  ];
  const most = Math.max(1, ...parts.map((p) => p.bytes));
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  return [
    {
      label: t('{0} can be freed', formatSpace(total)),
      items: parts.map((p) => ({ kind: 'space', share: p.bytes / most, ...p })),
    },
    { label: t('Biggest files'), items: biggest.map(fileRow) },
  ];
}

export function formatSpace(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  if (mb < 1000) return localizeQuantity(mb >= 1 || !bytes ? `${Math.round(mb)} MB` : `${Math.ceil(bytes / 1024)} KB`);
  const gb = bytes / 1024 ** 3;
  return localizeQuantity(gb >= 1024 ? `${(gb / 1024).toFixed(1)} TB` : `${gb >= 10 ? Math.round(gb) : gb.toFixed(1)} GB`);
}

/** What was asked first, then the other answers about this PC. */
function factAnswers(facts: PcFactsDto, asked: keyof typeof FACT_WORDS): Answer[] {
  const { battery } = facts;
  const percent = battery ? localizeQuantity(`${battery.percent}%`) : '';
  const batteryText = !battery
    ? t('This PC has no battery')
    : battery.pluggedIn
      ? battery.percent === 100
        ? t('{0}, fully charged', percent)
        : t('{0}, plugged in', percent)
      : battery.minutesLeft
        ? t('{0}, about {1} left', percent, formatDuration(Math.round(battery.minutesLeft / 5) * 300))
        : t('{0}, on battery', percent);
  const answers = {
    battery: [{ id: 'battery', icon: QUICK_ICONS.battery, name: batteryText, meta: t('Battery'), copy: batteryText }],
    space: facts.drives.map((d) => {
      const name = t('{0} free on {1}', formatSpace(d.availableBytes), d.drive);
      return { id: `space-${d.drive}`, icon: QUICK_ICONS.drive, name, meta: t('Out of {0}', formatSpace(d.totalBytes)), copy: name };
    }),
    ip: [
      {
        id: 'ip',
        icon: QUICK_ICONS.network,
        name: facts.networkAddress ?? t('Not connected to a network'),
        meta: t('IP address on your network'),
        copy: facts.networkAddress ?? '',
      },
    ],
  };
  const others = (Object.keys(answers) as (keyof typeof answers)[]).filter((key) => key !== asked);
  return [...answers[asked], ...others.flatMap((key) => answers[key])];
}

/** "Today, 11:20", "Yesterday", a weekday, or a date. */
export function noteTime(createdAtMs: number, now: number): string {
  const date = new Date(createdAtMs);
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const daysAgo = Math.ceil((midnight.getTime() - createdAtMs) / 86400000);
  const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (daysAgo <= 0) {
    return t('Today, {0}', new Intl.DateTimeFormat(formatLocale(), { timeStyle: 'short' }).format(date));
  }
  if (daysAgo === 1) return t('Yesterday');
  if (daysAgo < 7) return capitalize(new Intl.DateTimeFormat(getLanguage(), { weekday: 'long' }).format(date));
  return new Intl.DateTimeFormat(getLanguage(), { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

/** Words after "note" ("" for just the word), or null for other queries. */
function noteQuery(query: string): string | null {
  const match = /^notes?(?:\s+([\s\S]*))?$/i.exec(query.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/** How long and what for, after "focus". */
function focusQuery(query: string): { seconds: number; label: string } | null {
  const match = /^(?:focus|concentration)(?:\s+([\s\S]*))?$/i.exec(query.trim());
  if (!match) return null;
  const rest = (match[1] ?? '').trim();
  const timer = parseTimer(`timer ${rest}`);
  if (timer?.seconds) return { seconds: timer.seconds, label: timer.label };
  return { seconds: FOCUS_SECONDS, label: rest.replace(/^(?:on|for|sur|pour)\s+/i, '').slice(0, 60) };
}

export const isFocusQuery = (query: string) => focusQuery(query) !== null;

/** The saved website whose word starts the query, and the words after it. */
function siteQuery(sites: SiteDto[], query: string): { site: SiteDto; words: string } | null {
  const [, word, words] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(query.trim()) ?? [];
  const site = word && sites.find((s) => s.word === foldText(word));
  return site ? { site, words: (words ?? '').trim() } : null;
}

/** Text after "qr", or null for other queries. */
function qrQuery(query: string): string | null {
  const match = /^qr(?: code)?(?:\s+(.*))?$/i.exec(query.trim());
  return match ? (match[1] ?? '').trim() : null;
}

export interface QuickGroups {
  /** These alone, as for ":happy". */
  only?: LauncherGroup;
  /** The query can hardly mean anything else. */
  first: LauncherGroup[];
  /** The query may also be the start of an app's name. */
  afterApps: LauncherGroup[];
}

export function quickGroups(query: string, tools: QuickTools): QuickGroups {
  const q = foldText(query.trim()).replace(/\s+/g, ' ');
  const now = tools.now ?? Date.now();
  const first: LauncherGroup[] = [];
  const afterApps: LauncherGroup[] = [];

  const emoji = tools.quickTools ? emojiQuery(query) : null;
  if (emoji !== null) {
    const found = tools.emoji ? searchEmoji(tools.emoji, emoji) : [];
    return {
      only: { label: t('Emoji'), columns: 7, items: found.map((e) => ({ kind: 'emoji', emoji: e })) },
      first,
      afterApps,
    };
  }

  const converted = tools.conversions ? convert(query) : null;
  if (converted) {
    const [main, ...also] = converted.map((c) => ({
      kind: 'answer' as const,
      answer: { id: `convert-${c.id}`, icon: QUICK_ICONS.convert, name: c.text, meta: c.from, copy: c.copy },
    }));
    first.push({ label: t('Conversion'), items: [main] });
    if (also.length) first.push({ label: t('Also'), items: also });
  }

  // The user's own words, chosen to be typed in full.
  const workspaces = byWord(tools.workspaces ?? [], q);
  const snippets = byWord(tools.snippets ?? [], q);
  const workspaceGroup: LauncherGroup = {
    label: t('Workspaces'),
    items: [...workspaces.exact, ...workspaces.partial].map((workspace) => ({ kind: 'workspace', workspace })),
  };
  const snippetGroup: LauncherGroup = {
    label: t('Saved text'),
    items: [...snippets.exact, ...snippets.partial].map((snippet) => ({ kind: 'snippet', snippet })),
  };
  if (workspaceGroup.items.length) (workspaces.exact.length ? first : afterApps).push(workspaceGroup);
  if (snippetGroup.items.length) (snippets.exact.length ? first : afterApps).push(snippetGroup);

  const sites = tools.sites ?? [];
  const typedSite = siteQuery(sites, query);
  const siteRow = (site: SiteDto, words = ''): QuickItem => ({ kind: 'site', site, words });
  if (typedSite) {
    const others = sites.filter((s) => s !== typedSite.site).slice(0, MAX_PARTIAL);
    first.push({ label: t('Your websites'), items: [siteRow(typedSite.site, typedSite.words)] });
    if (typedSite.words) {
      first.push({ label: t('Others you made'), items: [...others.map((s) => siteRow(s)), { kind: 'site-new' }] });
    }
  } else if (tools.sites && SITE_WORDS.includes(q)) {
    afterApps.push({ label: t('Your websites'), items: [...sites.map((s) => siteRow(s)), { kind: 'site-new' }] });
  } else {
    const { exact, partial } = byWord(sites, q);
    const items = [...exact, ...partial].map((s) => siteRow(s));
    if (items.length) (exact.length ? first : afterApps).push({ label: t('Your websites'), items });
  }
  const install = tools.installs === undefined ? null : installGroup(query, tools.installs);
  if (install) first.push(install);
  if (!tools.quickTools) return { first, afterApps };

  const answer = (label: string, a: Answer): LauncherGroup => ({ label, items: [{ kind: 'answer', answer: a }] });
  const clock = worldClock(query, new Date(now));
  if (clock) first.push(answer(t('World clock'), { id: 'clock', icon: QUICK_ICONS.clock, ...clock, copy: clock.name }));
  const date = dateAnswer(query, new Date(now));
  if (date) first.push(answer(t('Date'), { id: 'date', icon: QUICK_ICONS.calendar, ...date, copy: date.name }));

  const password = passwordQuery(query);
  if (password) {
    const text = passwordOf(password.length);
    (password.typed ? first : afterApps).push(
      answer(t('New password'), {
        id: 'password',
        icon: QUICK_ICONS.key,
        name: text,
        meta: t('{0} characters, made on this PC', password.length),
        copy: text,
        isPrivate: true,
      })
    );
  }

  const timer = parseTimer(query);
  if (timer) {
    const running = (tools.timers ?? []).filter((r) => !r.rung);
    const target = timer.seconds === null ? afterApps : first;
    target.push({ label: t('Timer'), items: [{ kind: 'timer-start', seconds: timer.seconds, label: timer.label }] });
    if (running.length) target.push({ label: t('Running'), items: running.map((r) => ({ kind: 'timer', timer: r })) });
  }

  const focus = focusQuery(query);
  if (focus) {
    const running = (tools.timers ?? []).filter((r) => !r.rung && r.kind === 'focus');
    const quiet = SETTINGS_PAGES.filter((page) => page.id === 'do-not-disturb');
    const target = q === 'focus' ? afterApps : first;
    if (running.length) target.push({ label: t('Running'), items: running.map((r) => ({ kind: 'timer', timer: r })) });
    target.push({
      label: t('Focus'),
      items: [{ kind: 'focus-start', ...focus }, ...quiet.map((page) => ({ kind: 'setting' as const, page }))],
    });
  }

  const reminder = parseReminder(query, now);
  if (reminder) {
    const target = reminder.dueAtMs ? first : afterApps;
    target.push({ label: t('Reminder'), items: [{ kind: 'reminder-add', reminder }] });
    const coming = (tools.reminders ?? []).slice(0, MAX_REMINDERS);
    if (coming.length) target.push({ label: t('Coming up'), items: coming.map((r) => ({ kind: 'reminder', reminder: r })) });
  }

  if (tools.previousWindow && ON_TOP_WORDS.includes(q)) {
    first.push({ label: t('Your window'), items: [{ kind: 'on-top', window: tools.previousWindow }] });
  }

  const screenTool = (Object.keys(SCREEN_WORDS) as ScreenTool[]).find((key) => SCREEN_WORDS[key].includes(q));
  if (screenTool) {
    const others = (Object.keys(SCREEN_WORDS) as ScreenTool[]).filter((tool) => tool !== screenTool);
    afterApps.push({ label: t('Your screen'), items: [screenTool, ...others].map((tool) => ({ kind: 'screen', tool })) });
    const colors = screenTool === 'color' ? pickedColors() : [];
    if (colors.length) afterApps.push({ label: t('Last colours'), items: colors.map((color) => ({ kind: 'color', color })) });
  }

  const music = (Object.keys(MUSIC_WORDS) as (keyof typeof MUSIC_WORDS)[]).find((key) => MUSIC_WORDS[key].includes(q));
  if (music) {
    afterApps.push({ label: t('Music'), items: [music === 'show' ? { kind: 'music' } : { kind: 'music-control', action: music }] });
  }

  const note = noteQuery(query);
  if (note !== null) {
    const target = note ? first : afterApps;
    if (note) target.push({ label: t('Notes'), items: [{ kind: 'note-add', text: note }] });
    const notes = (tools.notes ?? []).slice(0, MAX_NOTES);
    if (notes.length) target.push({ label: t('Your notes'), items: notes.map((n) => ({ kind: 'note', note: n })) });
    else if (!note) target.push({ label: t('Notes'), items: [{ kind: 'note-add', text: '' }] });
  }

  const level = levelQuery(q);
  if (level) {
    const ids: LevelId[] = level.level === 'volume' ? ['volume', 'brightness'] : ['brightness', 'volume'];
    (level.target === undefined ? afterApps : first).push({
      label: t('Controls'),
      items: ids.map((id) => ({
        kind: 'level',
        level: id,
        value: tools.levels?.[id],
        target: id === level.level ? level.target : undefined,
      })),
    });
  }

  if (needsSpace(q) && tools.space) {
    first.push(...spaceGroups(tools.space, DOWNLOADS_WORDS.includes(q)).filter((g) => g.items.length));
  }

  const fact = factQuery(q);
  if (fact && tools.facts) {
    afterApps.push({ label: t('This PC'), items: factAnswers(tools.facts, fact).map((a) => ({ kind: 'answer', answer: a })) });
  }

  const layouts = tools.previousWindow ? matchLayouts(query) : null;
  if (layouts && tools.previousWindow) {
    const window = tools.previousWindow;
    afterApps.push({
      label: t('Move “{0}”', window.title),
      columns: 4,
      items: layouts.map((layout) => ({ kind: 'layout', layout, window })),
    });
  }

  const qr = qrQuery(query);
  if (qr !== null) (qr ? first : afterApps).push({ label: t('Link to phone'), items: [{ kind: 'qr', text: qr }] });
  return { first, afterApps };
}

export function quickItemKey(item: QuickItem): string {
  switch (item.kind) {
    case 'workspace':
      return item.workspace.id;
    case 'snippet':
      return item.snippet.id;
    case 'answer':
      return item.answer.id;
    case 'install':
      return `install-${item.apps.length > 1 ? 'all' : item.apps[0].id}`;
    case 'layout':
      return `layout-${item.layout.id}`;
    case 'emoji':
      return `emoji-${item.emoji.char}`;
    case 'timer':
      return item.timer.id;
    case 'note':
      return item.note.id;
    case 'level':
      return item.level;
    case 'site':
      return item.site.id;
    case 'reminder':
      return item.reminder.id;
    case 'screen':
      return `screen-${item.tool}`;
    case 'color':
      return item.color;
    case 'space':
      return `space-${item.part}`;
    case 'recycle-all':
    case 'install-note':
    case 'site-new':
    case 'focus-start':
    case 'reminder-add':
    case 'on-top':
    case 'music':
    case 'music-control':
    case 'timer-start':
    case 'note-add':
    case 'qr':
      return item.kind;
  }
}
