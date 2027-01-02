/** How the rows of `quickItems.ts` look. */
import type { WorkspaceItemDto } from '../lib/ipc';
import { formatLocale, localizeQuantity, t } from '../lib/i18n';
import { GlyphTile } from './GlyphTile';
import { formatSpace, noteTime, QUICK_ICONS, type QuickItem } from './quickItems';
import { reminderTime } from './reminders';
import { formatDuration } from './timers';
import { GLOBE_ICON } from './webSearch';

const ICONS = {
  layers: 'm12 4 8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  text: 'M5 7h14M5 12h14M5 17h9',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  plus: 'M12 5v14M5 12h14',
  note: 'M6 4h12v16H6zM9 8h6M9 12h6M9 16h3',
  volume: 'M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  brightness: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19',
  'screen-screenshot': 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z',
  'screen-color': 'M14 6l4 4M4 20l1-4 9-9 3 3-9 9zM15 5l2-2 4 4-2 2z',
  'screen-text': 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 9h8M12 9v7',
  bin: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  temporary: 'M14 3H6v18h12V7zM14 3v4h4',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 12h.01',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  music: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  phone: 'M8 3h8v18H8zM11 18h2',
};

export function workspaceItemName(item: WorkspaceItemDto): string {
  return item.kind === 'folder' ? t('{0} folder', item.name) : item.name;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** "amazon.com" of an address. */
export function siteHost(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/[/?#].*$/, '');
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const MUSIC_ICONS = {
  'play-pause': 'M7 5v14l6-7zM16 5v14M20 5v14',
  next: 'M6 5v14l10-7zM19 5v14',
  previous: 'M18 5v14L8 12zM5 5v14',
};

function snippetIcon(text: string): string {
  const value = text.trim();
  if (/^\S+@\S+\.\S+$/.test(value)) return ICONS.mail;
  return /^https?:\/\/\S+$/i.test(value) ? ICONS.link : ICONS.text;
}

export interface RowText {
  tile: React.ReactNode;
  name: string;
  /** A mark after the name. */
  tag?: string;
  meta?: string;
  hint: string;
  /** Shown instead of name and meta. */
  content?: React.ReactNode;
}

/** `item` is any row except the ones shown in a grid. `now` is for times that count down. */
export function describeQuickItem(
  item: Exclude<QuickItem, { kind: 'layout' | 'emoji' }>,
  now: number,
  setLevel: (level: 'volume' | 'brightness', percent: number) => void
): RowText {
  switch (item.kind) {
    case 'workspace': {
      const { items, name } = item.workspace;
      return {
        tile: <GlyphTile path={ICONS.layers} />,
        name,
        meta: items.map(workspaceItemName).join(', '),
        hint: t('Open all {0} ⏎', items.length),
      };
    }
    case 'snippet':
      return {
        tile: <GlyphTile path={snippetIcon(item.snippet.text)} />,
        name: item.snippet.name,
        meta: oneLine(item.snippet.text),
        hint: t('Paste ⏎'),
      };
    case 'answer': {
      const { icon, name, meta, copy } = item.answer;
      return { tile: <GlyphTile path={icon} />, name, meta, hint: copy ? t('Copy ⏎') : '' };
    }
    case 'timer-start': {
      const { seconds, label } = item;
      if (seconds === null) {
        return {
          tile: <GlyphTile path={QUICK_ICONS.clock} />,
          name: t('Type how long, as in “timer 10 min tea”'),
          meta: t('Up to 24 hours'),
          hint: '',
        };
      }
      const start = t('Start a {0} timer', formatDuration(seconds));
      const end = new Date(now + seconds * 1000);
      const time = new Intl.DateTimeFormat(formatLocale(), {
        timeStyle: seconds < 60 ? 'medium' : 'short',
      }).format(end);
      return {
        tile: <GlyphTile path={QUICK_ICONS.clock} />,
        name: label ? t('{0}: {1}', start, label) : start,
        meta: t('Rings at {0}, while DeskPilot is running', time),
        hint: t('Start ⏎'),
      };
    }
    case 'site': {
      const { site, words } = item;
      const takesWords = site.url.includes('{words}');
      return {
        tile: <GlyphTile path={GLOBE_ICON} />,
        name: words && takesWords ? t('Search {0} for “{1}”', site.name, words) : site.name,
        meta: takesWords && !words ? t('{0} + what you want', site.word) : siteHost(site.url),
        hint: t('Open ⏎'),
      };
    }
    case 'site-new':
      return {
        tile: <GlyphTile path={ICONS.plus} />,
        name: t('Make a new shortcut'),
        meta: t('Any website, any word'),
        hint: t('Open ⏎'),
      };
    case 'focus-start': {
      const start = t('Focus for {0}', formatDuration(item.seconds));
      return {
        tile: <GlyphTile path={ICONS.target} />,
        name: item.label ? t('{0}: {1}', start, item.label) : start,
        meta: t('Pip keeps watch in the corner of your screen'),
        hint: t('Start ⏎'),
      };
    }
    case 'reminder-add': {
      const { dueAtMs, repeat, text } = item.reminder;
      if (!dueAtMs || !text) {
        return {
          tile: <GlyphTile path={ICONS.bell} />,
          name: t('Type when and what, as in “remind me tomorrow at 6pm call mum”'),
          meta: dueAtMs ? reminderTime({ dueAtMs, repeat }, now) : t('Also “every monday at 8pm” or “in 10 min”'),
          hint: '',
        };
      }
      return {
        tile: <GlyphTile path={ICONS.bell} />,
        name: capitalize(text),
        meta: reminderTime({ dueAtMs, repeat }, now),
        hint: t('Save ⏎'),
      };
    }
    case 'reminder':
      return {
        tile: <GlyphTile path={ICONS.bell} />,
        name: capitalize(oneLine(item.reminder.text)),
        meta: reminderTime(item.reminder, now),
        hint: '',
      };
    case 'on-top':
      return {
        tile: <GlyphTile path={ICONS.pin} />,
        name: item.window.onTop ? t('Stop keeping this window on top') : t('Keep this window on top'),
        meta: item.window.title,
        hint: t('Change ⏎'),
      };
    case 'music':
      return { tile: <GlyphTile path={ICONS.music} />, name: t('Show what is playing'), hint: t('Show ⏎') };
    case 'music-control': {
      const names = { 'play-pause': t('Play or pause the music'), next: t('Next song'), previous: t('Previous song') };
      return { tile: <GlyphTile path={MUSIC_ICONS[item.action]} />, name: names[item.action], meta: t('Music'), hint: t('Run ⏎') };
    }
    case 'screen': {
      const texts = {
        screenshot: [t('Take a screenshot'), t('Choose an area and draw on it')],
        color: [t('Pick a colour'), t('From anywhere on your screen')],
        text: [t('Copy text from the screen'), t('Also from pictures and videos')],
      }[item.tool];
      return { tile: <GlyphTile path={ICONS[`screen-${item.tool}`]} />, name: texts[0], meta: texts[1], hint: t('Start ⏎') };
    }
    case 'color':
      return {
        tile: <span className="launcher-tile launcher-tile--color" style={{ backgroundColor: item.color }} aria-hidden="true" />,
        name: item.color,
        hint: t('Copy ⏎'),
      };
    case 'space': {
      const { part, bytes, count, share } = item;
      const names = { 'recycle-bin': t('Recycle Bin'), downloads: t('Old downloads'), temporary: t('Temporary files') };
      const icons = { 'recycle-bin': ICONS.bin, downloads: ICONS.download, temporary: ICONS.temporary };
      return {
        tile: <GlyphTile path={icons[part]} />,
        name: names[part],
        hint: '',
        content: (
          <span className="launcher-level launcher-space">
            <span className="launcher-item-name">{names[part]}</span>
            <span className="launcher-level-track" aria-hidden="true">
              <span style={{ width: `${bytes ? Math.max(2, share * 100) : 0}%` }} />
            </span>
            <span className="launcher-level-value" title={t('{0} files', count)}>
              {formatSpace(bytes)}
            </span>
          </span>
        ),
      };
    }
    case 'install': {
      const [app] = item.apps;
      const isAll = item.apps.length > 1;
      return {
        tile: <GlyphTile path={ICONS.download} />,
        name: isAll ? t('Update all {0} apps', item.apps.length) : app.name,
        meta: isAll
          ? item.apps.map((a) => a.name).join(', ')
          : item.isUpdate
            ? t('Version {0} is ready', app.version)
            : t('{0}, from winget', app.publisher),
        hint: item.isUpdate ? t('Update ⏎') : t('Install ⏎'),
      };
    }
    case 'install-note':
      return { tile: <GlyphTile path={ICONS.download} />, name: item.text, hint: '' };
    case 'recycle-all': {
      const bytes = item.files.reduce((sum, f) => sum + f.bytes, 0);
      return {
        tile: <GlyphTile path={ICONS.bin} />,
        name: t('Move all {0} to the Recycle Bin', item.files.length),
        meta: `${formatSpace(bytes)}, ${t('Asks first')}`,
        hint: t('Run ⏎'),
      };
    }
    case 'timer': {
      const { timer } = item;
      return {
        tile: <GlyphTile path={QUICK_ICONS.clock} />,
        name: timer.label || (timer.kind === 'focus' ? t('Focus for {0}', formatDuration(timer.seconds)) : t('{0} timer', formatDuration(timer.seconds))),
        meta: t('{0} left', formatDuration(Math.ceil((timer.pausedMs ?? timer.endsAtMs - now) / 1000))),
        hint: '',
      };
    }
    case 'note-add':
      return item.text
        ? {
            tile: <GlyphTile path={ICONS.plus} />,
            name: t('Save “{0}”', item.text),
            meta: t('Kept on this PC only'),
            hint: t('Save ⏎'),
          }
        : {
            tile: <GlyphTile path={ICONS.plus} />,
            name: t('Type your note, as in “note buy a birthday card”'),
            meta: t('Kept on this PC only'),
            hint: '',
          };
    case 'note':
      return {
        tile: <GlyphTile path={ICONS.note} />,
        name: oneLine(item.note.text),
        meta: noteTime(item.note.createdAtMs, now),
        hint: t('Copy ⏎'),
      };
    case 'qr':
      return {
        tile: <GlyphTile path={ICONS.phone} />,
        name: t('Open a link on your phone'),
        meta: t('Shows a QR code of the last link you copied'),
        hint: t('Show ⏎'),
      };
    case 'level': {
      const { level, target } = item;
      const value = target ?? item.value;
      const name = level === 'volume' ? t('Volume') : t('Brightness');
      const unknown = level === 'volume' ? t('No speakers were found.') : t('This screen’s brightness can’t be changed from here.');
      return {
        tile: <GlyphTile path={ICONS[level]} />,
        name,
        hint: '',
        content: (
          <span className="launcher-level">
            <span className="launcher-item-name">{name}</span>
            {item.value === undefined ? null : item.value === null ? (
              <span className="launcher-item-meta">{unknown}</span>
            ) : (
              <>
                <span
                  className="launcher-level-track"
                  onClick={(e) => {
                    e.stopPropagation();
                    const box = e.currentTarget.getBoundingClientRect();
                    setLevel(level, Math.round(((e.clientX - box.left) / box.width) * 100));
                  }}
                >
                  <span style={{ width: `${value}%` }} />
                </span>
                <span className="launcher-level-value">{localizeQuantity(`${value}%`)}</span>
              </>
            )}
          </span>
        ),
      };
    }
  }
}
