/** Finding emoji by name: ":happy". The list is loaded the first time it is needed. */
import { foldText } from '../components/appSearch';
import { getLanguage } from '../lib/i18n';

/** The emoji, its name and search words in English, then in French, and 1 when it is recent. */
type Entry = [string, string, string, string, string, (0 | 1)?];

export interface Emoji {
  char: string;
  name: string;
}

interface SearchableEmoji {
  char: string;
  names: { en: string; fr: string };
  folded: { name: string; words: string[] }[];
}

const MAX_RESULTS = 35;
/** Shown for ":" alone. */
const POPULAR = '😀 😂 🥰 😍 😊 😎 🥳 😉 😅 🤔 😢 😭 😡 😴 👍 👎 👏 🙏 🙌 👋 💪 ❤️ 💔 🔥 ✨ 🎉 ✅ ❌ ⚠️ 💡 🚀 ✈️ ☕ 🎂 📌'.split(' ');

let loading: Promise<SearchableEmoji[]> | null = null;

export function loadEmoji(): Promise<SearchableEmoji[]> {
  loading ??= import('./emoji.json').then((module) => {
    const canShow = recentEmojiCheck();
    return (module.default as unknown as Entry[])
      .filter(([char, , , , , recent]) => !recent || canShow(char))
      .map(([char, en, enWords, fr, frWords]) => ({
        char,
        names: { en, fr },
        folded: [
          { name: foldText(en), words: foldText(`${en} ${enWords}`).split(/[\s-]+/) },
          { name: foldText(fr), words: foldText(`${fr} ${frWords}`).split(/[\s’'-]+/) },
        ],
      }));
  });
  loading.catch(() => (loading = null));
  return loading;
}

/**
 * Older versions of Windows have no picture for recent emoji and draw an empty box in the text
 * colour. Emoji ignore the text colour, so a drawing with only that colour in it is a box.
 */
function recentEmojiCheck(): (char: string) => boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    // No canvas: nothing can be checked.
  }
  if (!context) return () => true;
  const c = context;
  c.font = '18px "Segoe UI Emoji"';
  c.textBaseline = 'top';
  c.fillStyle = '#f0f';
  return (char) => {
    c.clearRect(0, 0, 24, 24);
    c.fillText(char, 0, 2);
    const { data } = c.getImageData(0, 0, 24, 24);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 200 && (data[i] < 200 || data[i + 1] > 60 || data[i + 2] < 200)) return true;
    }
    return false;
  };
}

/** Words typed after ":", or null for other queries. */
export function emojiQuery(query: string): string | null {
  return query.trimStart().startsWith(':') ? foldText(query.trim().slice(1)).trim() : null;
}

/** Best matches first: the name, then words of the name, then related words. */
export function searchEmoji(list: SearchableEmoji[], words: string): Emoji[] {
  const show = (e: SearchableEmoji): Emoji => ({ char: e.char, name: e.names[getLanguage()] });
  if (!words) {
    const byChar = new Map(list.map((e) => [e.char, e]));
    return POPULAR.map((char) => byChar.get(char)).filter((e) => e !== undefined).map(show);
  }
  const wanted = words.split(/\s+/);
  const languages = getLanguage() === 'fr' ? [1, 0] : [0, 1];
  const scored: { emoji: SearchableEmoji; score: number }[] = [];
  for (const emoji of list) {
    let best = Infinity;
    languages.forEach((index, order) => {
      const { name, words: own } = emoji.folded[index];
      if (!wanted.every((w) => own.some((o) => o.startsWith(w)))) return;
      const inName = wanted.every((w) => ` ${name}`.includes(` ${w}`));
      const wholeWords = wanted.every((w) => own.includes(w));
      const rank = name === words ? 0 : name.startsWith(words) ? 1 : (wholeWords ? 2 : 4) + (inName ? 0 : 1);
      best = Math.min(best, rank + order * 6);
    });
    if (best < Infinity) scored.push({ emoji, score: best });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_RESULTS)
    .map((s) => show(s.emoji));
}

export type EmojiList = SearchableEmoji[];
