/** How the rows of `quickItems.ts` look. */
import type { WorkspaceItemDto } from '../lib/ipc';
import { formatLocale, localizeQuantity, t } from '../lib/i18n';
import { GlyphTile } from './GlyphTile';
import { noteTime, QUICK_ICONS, type QuickItem } from './quickItems';
import { formatDuration } from './timers';

const ICONS = {
  layers: 'm12 4 8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  text: 'M5 7h14M5 12h14M5 17h9',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  plus: 'M12 5v14M5 12h14',
  note: 'M6 4h12v16H6zM9 8h6M9 12h6M9 16h3',
  volume: 'M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  brightness: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19',
  phone: 'M8 3h8v18H8zM11 18h2',
};

export function workspaceItemName(item: WorkspaceItemDto): string {
  return item.kind === 'folder' ? t('{0} folder', item.name) : item.name;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

function snippetIcon(text: string): string {
  const value = text.trim();
  if (/^\S+@\S+\.\S+$/.test(value)) return ICONS.mail;
  return /^https?:\/\/\S+$/i.test(value) ? ICONS.link : ICONS.text;
}

export interface RowText {
  tile: React.ReactNode;
  name: string;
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
        hour: '2-digit',
        minute: '2-digit',
        ...(seconds < 60 ? { second: '2-digit' } : {}),
      }).format(end);
      return {
        tile: <GlyphTile path={QUICK_ICONS.clock} />,
        name: label ? t('{0}: {1}', start, label) : start,
        meta: t('Rings at {0}, while DeskPilot is running', time),
        hint: t('Start ⏎'),
      };
    }
    case 'timer': {
      const { timer } = item;
      return {
        tile: <GlyphTile path={QUICK_ICONS.clock} />,
        name: timer.label || t('{0} timer', formatDuration(timer.seconds)),
        meta: t('{0} left', formatDuration(Math.ceil((timer.endsAtMs - now) / 1000))),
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
