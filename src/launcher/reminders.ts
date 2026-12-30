/** Reminders in the user's own words: "remind me tomorrow at 6pm call mum". */
import { foldText } from '../components/appSearch';
import { formatLocale, getLanguage, t } from '../lib/i18n';
import type { ReminderDto, ReminderRepeat } from '../lib/ipc';

export interface ReminderQuery {
  /** Null while no time that is still to come was typed. */
  dueAtMs: number | null;
  repeat: ReminderRepeat;
  text: string;
}

const START = /^(?:remind(?:ers?| me)?|rappel(?:s|le[- ]moi|er)?)(?:\s+([\s\S]*))?$/i;

/** Sunday first, as in Date. English, then French. */
const DAYS = [
  ['sunday', 'dimanche'],
  ['monday', 'lundi'],
  ['tuesday', 'mardi'],
  ['wednesday', 'mercredi'],
  ['thursday', 'jeudi'],
  ['friday', 'vendredi'],
  ['saturday', 'samedi'],
];
const MONTHS = [
  ['january', 'jan', 'janvier'],
  ['february', 'feb', 'fevrier'],
  ['march', 'mar', 'mars'],
  ['april', 'apr', 'avril'],
  ['may', 'mai'],
  ['june', 'jun', 'juin'],
  ['july', 'jul', 'juillet'],
  ['august', 'aug', 'aout'],
  ['september', 'sep', 'septembre'],
  ['october', 'oct', 'octobre'],
  ['november', 'nov', 'novembre'],
  ['december', 'dec', 'decembre'],
];
const DAY = DAYS.flat().join('|');
const MONTH = MONTHS.flat().sort((a, b) => b.length - a.length).join('|');
const indexIn = (lists: string[][], word: string) => lists.findIndex((names) => names.includes(word));

interface When {
  /** Milliseconds from now, for "in 10 min". */
  after?: number;
  /** Days from today. */
  days?: number;
  weekday?: number;
  date?: { day: number; month: number };
  minutes?: number;
  /** The hour was typed without saying morning or evening. */
  unsure?: boolean;
  repeat?: ReminderRepeat;
}

const clock = (hour: number, minute: number, half: string | undefined): When | null => {
  if (minute > 59 || hour > (half ? 12 : 23)) return null;
  if (!half) return { minutes: hour * 60 + minute };
  return { minutes: ((hour % 12) + (half.startsWith('p') ? 12 : 0)) * 60 + minute };
};

/** Each part of a time, without accents and in lower case. */
const PARTS: [string, (m: string[]) => When | null][] = [
  [
    '(?:in|dans) (\\d{1,4}|an?|une?) ?(min|mins|minutes?|h|hours?|heures?|days?|jours?|weeks?|semaines?)',
    ([, amount, unit]) => {
      const count = /^\d/.test(amount) ? Number(amount) : 1;
      if (/^[dj]/.test(unit)) return { days: count };
      if (/^[ws]/.test(unit)) return { days: count * 7 };
      return { after: count * (unit.startsWith('m') ? 60000 : 3600000) };
    },
  ],
  ['every day|daily|tous les jours|chaque jour', () => ({ repeat: 'daily' })],
  [`(?:every|chaque|tous les) (${DAY})s?`, ([, day]) => ({ weekday: indexIn(DAYS, day), repeat: 'weekly' })],
  ['every week|weekly|toutes les semaines|chaque semaine', () => ({ repeat: 'weekly' })],
  ['today|aujourd.?hui', () => ({ days: 0 })],
  ['tonight|ce soir', () => ({ days: 0, minutes: 20 * 60 })],
  ['tomorrow|demain', () => ({ days: 1 })],
  [`(?:on |next |le )?(${DAY})(?: prochain)?`, ([, day]) => ({ weekday: indexIn(DAYS, day) })],
  [
    `(?:on |le )?(\\d{1,2}) (${MONTH})`,
    ([, day, month]) => ({ date: { day: Number(day), month: indexIn(MONTHS, month) } }),
  ],
  [
    `(?:on )?(${MONTH}) (\\d{1,2})`,
    ([, month, day]) => ({ date: { day: Number(day), month: indexIn(MONTHS, month) } }),
  ],
  ['(?:at |a )?(?:noon|midi)', () => ({ minutes: 12 * 60 })],
  ['(?:at |a )?(\\d{1,2})(?::(\\d{2}))? ?(am|pm)', ([, h, m, half]) => clock(Number(h), Number(m ?? 0), half)],
  ['(?:at |a )?(\\d{1,2})(?::| ?h ?)(\\d{2})', ([, h, m]) => clock(Number(h), Number(m), undefined)],
  ['(?:a )?(\\d{1,2}) ?(?:h|heures?)', ([, h]) => clock(Number(h), 0, undefined)],
  ['(?:at|a) (\\d{1,2})', ([, h]) => ({ ...clock(Number(h), 0, undefined), unsure: Number(h) >= 1 && Number(h) < 7 })],
];

const PATTERNS = PARTS.map(([source, read]) => ({
  first: new RegExp(`^(?:${source})(?=[\\s,]|$)`),
  last: new RegExp(`(?:^|[\\s,])(?:${source})$`),
  read,
}));

/** Same length as the text, so what is matched can be cut out of the original. */
function plain(text: string): string {
  return [...text].map((c) => { const f = foldText(c); return f.length === c.length ? f : c.toLowerCase(); }).join('');
}

/** Takes the parts of a time off both ends of the text. */
function takeTime(original: string): { when: When; found: boolean; text: string } {
  let text = original.trim().replace(/\s+/g, ' ');
  const when: When = {};
  let found = false;
  const take = (side: 'first' | 'last'): boolean => {
    const folded = plain(text);
    for (const pattern of PATTERNS) {
      const match = pattern[side].exec(folded);
      const part = match && pattern.read([...match]);
      // Each part is said once: "at 6pm meet at 7pm" is at six.
      if (!match || !part || Object.keys(part).some((key) => key !== 'unsure' && key in when)) continue;
      Object.assign(when, part);
      text = side === 'first' ? text.slice(match[0].length) : text.slice(0, match.index);
      text = text.replace(/^[\s,]+|[\s,]+$/g, '');
      found = true;
      return true;
    }
    return false;
  };
  while (take('first'));
  while (take('last'));
  return { when, found, text };
}

function resolve(when: When, now: number): number | null {
  if (when.after) return now + when.after;
  const start = new Date(now);
  const at = (days: number) => {
    const time = when.minutes ?? 9 * 60;
    return new Date(start.getFullYear(), start.getMonth(), start.getDate() + days, 0, time).getTime();
  };
  if (when.date) {
    const { day, month } = when.date;
    const time = when.minutes ?? 9 * 60;
    for (const year of [start.getFullYear(), start.getFullYear() + 1]) {
      const date = new Date(year, month, day, 0, time);
      if (date.getDate() === day && date.getTime() > now) return date.getTime();
    }
    return null;
  }
  if (when.weekday !== undefined) {
    const days = (when.weekday - start.getDay() + 7) % 7;
    return at(days) > now ? at(days) : at(days + 7);
  }
  if (when.days !== undefined) return at(when.days) > now ? at(when.days) : null;
  if (when.minutes === undefined && !when.repeat) return null;
  if (at(0) > now) return at(0);
  return at(when.repeat === 'weekly' ? 7 : 1);
}

/** Null when the query is not about reminders. */
export function parseReminder(query: string, now: number): ReminderQuery | null {
  const match = START.exec(query.trim());
  if (!match) return null;
  const lead = /^(?:me\s+|moi\s+)?(?:(?:to|that|of|about|de|que)\s+|d['’](?=\S))?/i;
  const { when, found, text } = takeTime((match[1] ?? '').replace(lead, ''));
  // "at 6" is in the evening, unless a morning was asked for by its full time.
  if (when.unsure && when.minutes !== undefined) when.minutes += 12 * 60;
  return {
    dueAtMs: found ? resolve(when, now) : null,
    repeat: when.repeat ?? 'never',
    text: text.replace(lead, '').slice(0, 200),
  };
}

const format = (options: Intl.DateTimeFormatOptions, date: Date, locale = getLanguage() as string) =>
  new Intl.DateTimeFormat(locale, options).format(date);

/** "Tomorrow at 18:00", "Friday at 09:00", "Every Monday at 20:00" or "12 March at 09:00". */
export function reminderTime({ dueAtMs, repeat }: Pick<ReminderDto, 'dueAtMs' | 'repeat'>, now: number): string {
  const date = new Date(dueAtMs);
  const time = format({ timeStyle: 'short' }, date, formatLocale());
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(dueAtMs) - midnight(now)) / 86400000);
  const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const weekday = format({ weekday: 'long' }, date);
  if (repeat === 'daily') return t('Every day at {0}', time);
  if (repeat === 'weekly') return t('Every {0} at {1}', weekday, time);
  if (days === 0) return t('Today at {0}', time);
  if (days === 1) return t('Tomorrow at {0}', time);
  if (days < 7) return t('{0} at {1}', capitalize(weekday), time);
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  return t('{0} at {1}', format({ day: 'numeric', month: 'long', year: isThisYear ? undefined : 'numeric' }, date), time);
}
