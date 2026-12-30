/** Clipboard history in the launcher: which queries show it, and how each copy is described. */
import { foldText } from '../components/appSearch';
import { formatRelativeTime } from '../components/HomeView';
import type { ClipDto, ClipKind } from '../lib/ipc';
import { t } from '../lib/i18n';

/** Words typed after "clip" or "clipboard" ("" for just the word), or null for other queries. */
export function clipQuery(query: string): string | null {
  const match = /^(?:clip|clipboard|presse-papiers?)(?:\s+(.*))?$/i.exec(query.trim());
  return match ? (match[1] ?? '') : null;
}

const KINDS: { id: ClipKind; label: string }[] = [
  { id: 'text', label: 'Text' },
  { id: 'link', label: 'Link' },
  { id: 'color', label: 'Color' },
  { id: 'code', label: 'Code' },
  { id: 'picture', label: 'Picture' },
];

function kindLabel(kind: ClipKind): string {
  return t(KINDS.find((k) => k.id === kind)?.label ?? 'Text');
}

export function clipName(clip: ClipDto): string {
  return clip.kind === 'picture' ? t('Picture, {0} × {1}', clip.width ?? 0, clip.height ?? 0) : clip.preview;
}

/** "Copied from Notepad, 2 min ago", or "Link, 2 min ago" when the app is not known. */
export function clipDetail(clip: ClipDto, now?: number): string {
  const from = clip.source ? t('Copied from {0}', clip.source) : kindLabel(clip.kind);
  const time = formatRelativeTime(clip.copiedAtMs, now);
  const detail = `${from}, ${time.charAt(0).toLowerCase()}${time.slice(1)}`;
  return clip.kept ? `${t('Kept')} · ${detail}` : detail;
}

/** Copies that contain every typed word in their text, app, kind ("picture") or "kept". */
export function filterClips(clips: ClipDto[], words: string): ClipDto[] {
  const wanted = foldText(words).split(/\s+/).filter(Boolean);
  if (!wanted.length) return clips;
  return clips.filter((clip) => {
    const text = foldText(
      `${clipName(clip)} ${clip.source ?? ''} ${kindLabel(clip.kind)} ${clip.kept ? t('Kept') : ''}`
    );
    return wanted.every((word) => text.includes(word));
  });
}

/** Splits copies, newest first, into those of today and older ones. */
export function groupClipsByDay(clips: ClipDto[], now: Date = new Date()): { today: ClipDto[]; earlier: ClipDto[] } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return {
    today: clips.filter((c) => c.copiedAtMs >= midnight),
    earlier: clips.filter((c) => c.copiedAtMs < midnight),
  };
}
