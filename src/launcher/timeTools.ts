/** Answers about time and dates, and new passwords. Everything is worked out on this PC. */
import { foldText } from '../components/appSearch';
import { formatLocale, getLanguage, t } from '../lib/i18n';

export interface TimeAnswer {
  name: string;
  meta: string;
}

/** Cities and countries that are not the name of a time zone, in English and French. */
const PLACES: Record<string, string> = {
  'America/New_York': 'New York,Washington,Boston,Miami,Atlanta,Philadelphia,Orlando',
  'America/Los_Angeles': 'Los Angeles,San Francisco,Seattle,Las Vegas,San Diego,California,Californie,Silicon Valley',
  'America/Chicago': 'Chicago,Houston,Dallas,Austin,Texas,New Orleans',
  'America/Denver': 'Denver,Salt Lake City',
  'America/Toronto': 'Toronto,Montreal,Montréal,Ottawa,Quebec,Québec',
  'America/Vancouver': 'Vancouver',
  'America/Mexico_City': 'Mexico City,Mexico,Mexique',
  'America/Sao_Paulo': 'Sao Paulo,São Paulo,Rio de Janeiro,Rio,Brazil,Brésil,Brasilia',
  'America/Argentina/Buenos_Aires': 'Buenos Aires,Argentina,Argentine',
  'America/Bogota': 'Bogota,Colombia,Colombie',
  'America/Lima': 'Lima,Peru,Pérou',
  'America/Santiago': 'Santiago,Chile,Chili',
  'Europe/London': 'London,Londres,England,Angleterre,United Kingdom,UK,Royaume-Uni,Edinburgh,Manchester',
  'Europe/Paris': 'Paris,France,Lyon,Marseille,Toulouse,Nice,Bordeaux,Lille',
  'Europe/Brussels': 'Brussels,Bruxelles,Belgium,Belgique',
  'Europe/Zurich': 'Zurich,Geneva,Genève,Switzerland,Suisse,Lausanne',
  'Europe/Berlin': 'Berlin,Germany,Allemagne,Munich,Hamburg,Frankfurt,Francfort,Cologne',
  'Europe/Madrid': 'Madrid,Spain,Espagne,Barcelona,Barcelone,Seville,Valencia',
  'Europe/Lisbon': 'Lisbon,Lisbonne,Portugal,Porto',
  'Europe/Rome': 'Rome,Italy,Italie,Milan,Naples,Venice,Venise,Florence,Turin',
  'Europe/Amsterdam': 'Amsterdam,Netherlands,Pays-Bas,Rotterdam',
  'Europe/Vienna': 'Vienna,Vienne,Austria,Autriche',
  'Europe/Copenhagen': 'Copenhagen,Copenhague,Denmark,Danemark',
  'Europe/Stockholm': 'Stockholm,Sweden,Suède',
  'Europe/Oslo': 'Oslo,Norway,Norvège',
  'Europe/Helsinki': 'Helsinki,Finland,Finlande',
  'Europe/Warsaw': 'Warsaw,Varsovie,Poland,Pologne,Krakow',
  'Europe/Prague': 'Prague,Czechia',
  'Europe/Athens': 'Athens,Athènes,Greece,Grèce',
  'Europe/Istanbul': 'Istanbul,Turkey,Turquie,Ankara',
  'Europe/Kiev': 'Kyiv,Kiev,Ukraine',
  'Europe/Moscow': 'Moscow,Moscou,Russia,Russie',
  'Europe/Dublin': 'Dublin,Ireland,Irlande',
  'Africa/Casablanca': 'Casablanca,Morocco,Maroc,Rabat,Marrakech,Marrakesh,Tangier,Tanger,Fes,Fès,Agadir',
  'Africa/Algiers': 'Algiers,Alger,Algeria,Algérie,Oran',
  'Africa/Tunis': 'Tunis,Tunisia,Tunisie',
  'Africa/Cairo': 'Cairo,Le Caire,Egypt,Égypte',
  'Africa/Lagos': 'Lagos,Nigeria,Abuja',
  'Africa/Dakar': 'Dakar,Senegal,Sénégal',
  'Africa/Abidjan': 'Abidjan,Ivory Coast,Côte d’Ivoire',
  'Africa/Johannesburg': 'Johannesburg,South Africa,Afrique du Sud,Cape Town,Le Cap',
  'Africa/Nairobi': 'Nairobi,Kenya',
  'Asia/Jerusalem': 'Jerusalem,Jérusalem,Tel Aviv,Israel,Israël',
  'Asia/Beirut': 'Beirut,Beyrouth,Lebanon,Liban',
  'Asia/Riyadh': 'Riyadh,Riyad,Saudi Arabia,Arabie saoudite,Jeddah,Mecca,La Mecque',
  'Asia/Dubai': 'Dubai,Dubaï,Abu Dhabi,Emirates,Émirats',
  'Asia/Qatar': 'Doha,Qatar',
  'Asia/Tehran': 'Tehran,Téhéran,Iran',
  'Asia/Karachi': 'Karachi,Pakistan,Lahore,Islamabad',
  'Asia/Kolkata': 'Mumbai,Delhi,New Delhi,India,Inde,Bangalore,Kolkata,Chennai',
  'Asia/Dhaka': 'Dhaka,Bangladesh',
  'Asia/Bangkok': 'Bangkok,Thailand,Thaïlande',
  'Asia/Ho_Chi_Minh': 'Ho Chi Minh City,Hanoi,Hanoï,Vietnam',
  'Asia/Jakarta': 'Jakarta,Indonesia,Indonésie',
  'Asia/Singapore': 'Singapore,Singapour',
  'Asia/Kuala_Lumpur': 'Kuala Lumpur,Malaysia,Malaisie',
  'Asia/Manila': 'Manila,Manille,Philippines',
  'Asia/Hong_Kong': 'Hong Kong',
  'Asia/Shanghai': 'Shanghai,Beijing,Pékin,China,Chine,Shenzhen',
  'Asia/Taipei': 'Taipei,Taiwan',
  'Asia/Seoul': 'Seoul,Séoul,Korea,Corée,South Korea',
  'Asia/Tokyo': 'Tokyo,Japan,Japon,Osaka,Kyoto',
  'Australia/Sydney': 'Sydney,Australia,Australie,Canberra',
  'Australia/Melbourne': 'Melbourne',
  'Pacific/Auckland': 'Auckland,New Zealand,Nouvelle-Zélande,Wellington',
  UTC: 'UTC,GMT',
};

let places: { name: string; folded: string; zone: string }[] | null = null;

function allPlaces() {
  if (places) return places;
  const list = Object.entries(PLACES).flatMap(([zone, names]) => names.split(',').map((name) => ({ name, zone })));
  // Every other time zone is named after a city too, as in "Pacific/Pago_Pago".
  const { supportedValuesOf } = Intl as { supportedValuesOf?: (key: 'timeZone') => string[] };
  for (const zone of supportedValuesOf?.('timeZone') ?? []) {
    if (zone.includes('/') && !zone.startsWith('Etc/')) {
      list.push({ name: zone.slice(zone.lastIndexOf('/') + 1).replace(/_/g, ' '), zone });
    }
  }
  places = list.map((p) => ({ ...p, folded: foldText(p.name).replace(/[-’']/g, ' ') }));
  return places;
}

/** Minutes a zone is ahead of UTC at `now`. */
function offsetMinutes(now: Date, timeZone?: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((local - Math.floor(now.getTime() / 60000) * 60000) / 60000);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "time in tokyo". The start of a name is enough. */
export function worldClock(query: string, now: Date = new Date()): TimeAnswer | null {
  const match = /^(?:time|clock|heure|quelle heure)\s+(?:in|at|a|au|en)\s+(.{2,40})$/.exec(foldText(query.trim()));
  if (!match) return null;
  const wanted = match[1].trim().replace(/[-’']/g, ' ');
  const list = allPlaces();
  const typed = query.trim().toLowerCase();
  const place =
    // Some names only differ in their accents: the one that was typed wins.
    list.find((p) => p.folded === wanted && typed.endsWith(p.name.toLowerCase())) ??
    list.find((p) => p.folded === wanted) ??
    list.find((p) => p.folded.startsWith(wanted));
  if (!place) return null;
  const locale = formatLocale();
  const time = new Intl.DateTimeFormat(locale, { timeZone: place.zone, hour: '2-digit', minute: '2-digit' }).format(now);
  const day = capitalize(new Intl.DateTimeFormat(getLanguage(), { timeZone: place.zone, weekday: 'long' }).format(now));
  const difference = offsetMinutes(now, place.zone) - offsetMinutes(now);
  const hours = Math.floor(Math.abs(difference) / 60);
  const minutes = Math.abs(difference) % 60;
  const amount = minutes ? `${hours} h ${String(minutes).padStart(2, '0')}` : `${hours} h`;
  const relation =
    difference === 0 ? t('same time as you') : difference > 0 ? t('{0} ahead of you', amount) : t('{0} behind you', amount);
  return { name: t('{0} in {1}', time, place.name), meta: `${day}, ${relation}` };
}

const MONTHS = [
  'jan,january,janv,janvier',
  'feb,february,fev,fevr,fevrier',
  'mar,march,mars',
  'apr,april,avr,avril',
  'may,mai',
  'jun,june,juin',
  'jul,july,juil,juillet',
  'aug,august,aout',
  'sep,sept,september,septembre',
  'oct,october,octobre',
  'nov,november,novembre',
  'dec,december,decembre',
].map((names) => names.split(','));

/** Days are counted in UTC, where every day has 24 hours. */
function utcDay(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month, day));
  const isReal = date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day;
  return isReal && year >= 1000 ? date : null;
}

const DAY_MS = 86400000;

/** A date in one of the usual forms. Without a year, it is the next one, or the last one. */
function parseDate(text: string, today: Date, past: boolean): Date | null {
  if (/^(today|now|aujourd ?hui)$/.test(text)) return today;
  if (/^(tomorrow|demain)$/.test(text)) return new Date(today.getTime() + DAY_MS);
  if (/^(yesterday|hier)$/.test(text)) return new Date(today.getTime() - DAY_MS);
  const inYear = (day: number, month: number, year?: string): Date | null => {
    if (month < 0) return null;
    if (year) return utcDay(Number(year), month, day);
    // 29 February may be a few years away.
    for (let i = 0; i < 9; i++) {
      const date = utcDay(today.getUTCFullYear() + (past ? -i : i), month, day);
      if (date && (past ? date <= today : date >= today)) return date;
    }
    return null;
  };
  if (/^(christmas|xmas|noel)$/.test(text)) return inYear(25, 11);
  if (/^(new year|nouvel an)$/.test(text)) return inYear(1, 0);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return inYear(Number(iso[3]), Number(iso[2]) - 1, iso[1]);
  const numbers = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}))?$/.exec(text);
  if (numbers) {
    const order = new Intl.DateTimeFormat(formatLocale()).formatToParts(today).map((p) => p.type);
    const monthFirst = order.indexOf('month') < order.indexOf('day');
    const [day, month] = monthFirst ? [numbers[2], numbers[1]] : [numbers[1], numbers[2]];
    return Number(month) <= 12 ? inYear(Number(day), Number(month) - 1, numbers[3]) : null;
  }
  const named = /^(\d{1,2})(?:st|nd|rd|th|er)? (?:of )?([a-z]+)\.?(?:,? (\d{4}))?$/.exec(text);
  const american = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(text);
  const monthOf = (word: string) => MONTHS.findIndex((names) => names.includes(word));
  if (named) return inYear(Number(named[1]), monthOf(named[2]), named[3]);
  if (american) return inYear(Number(american[2]), monthOf(american[1]), american[3]);
  return null;
}

function longDate(date: Date, weekday: boolean): string {
  return new Intl.DateTimeFormat(getLanguage() === 'fr' ? 'fr' : 'en-GB', {
    timeZone: 'UTC',
    ...(weekday ? { weekday: 'long' } : {}),
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

const STEPS: { words: string; days?: number; months?: number }[] = [
  { words: 'day,days,d,jour,jours,j', days: 1 },
  { words: 'week,weeks,w,semaine,semaines', days: 7 },
  { words: 'month,months,mois', months: 1 },
  { words: 'year,years,y,an,ans,annee,annees', months: 12 },
];

/** "days until 14 july", "days since 1 may 2020", "today + 45 days" and "14 july - 2 weeks". */
export function dateAnswer(query: string, now: Date = new Date()): TimeAnswer | null {
  const text = foldText(query.trim()).replace(/[’']/g, ' ').replace(/\s+/g, ' ').slice(0, 80);
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));

  const count = /^(?:days|jours) (until|till|to|avant|jusqu au|jusqu a|since|depuis)(?: le)? (.+)$/.exec(text);
  if (count) {
    const since = /^(since|depuis)$/.test(count[1]);
    const date = parseDate(count[2], today, since);
    if (!date) return null;
    const days = Math.round((since ? -1 : 1) * ((date.getTime() - today.getTime()) / DAY_MS));
    const number = new Intl.NumberFormat(getLanguage()).format(Math.abs(days));
    const amount = Math.abs(days) === 1 ? t('1 day') : t('{0} days', number);
    return { name: days < 0 ? t('{0} ago', amount) : amount, meta: capitalize(longDate(date, true)) };
  }

  const sum = /^(.+?) ?([+-]) ?(\d{1,5}) ?([a-z]+)$/.exec(text);
  if (sum) {
    const date = parseDate(sum[1], today, false);
    const step = STEPS.find((s) => s.words.split(',').includes(sum[4]));
    if (!date || !step) return null;
    const amount = Number(sum[3]) * (sum[2] === '-' ? -1 : 1);
    let result = new Date(date.getTime() + amount * (step.days ?? 0) * DAY_MS);
    if (step.months) {
      const month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount * step.months, 1));
      // 31 January + 1 month is the last day of February.
      const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
      month.setUTCDate(Math.min(date.getUTCDate(), last));
      result = month;
    }
    if (Number.isNaN(result.getTime()) || result.getUTCFullYear() < 1 || result.getUTCFullYear() > 9999) return null;
    const weekday = new Intl.DateTimeFormat(getLanguage(), { timeZone: 'UTC', weekday: 'long' }).format(result);
    return { name: longDate(result, false), meta: capitalize(weekday) };
  }
  return null;
}

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 64;
/** Without characters that look alike, such as 0 and O or 1 and l. */
const PASSWORD_SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!#$%&*+-=?@_'];
const PASSWORD_CHARS = PASSWORD_SETS.join('');

/** The length asked for with "password 20"; 16 for just "password". Null for other queries. */
export function passwordQuery(query: string): { length: number; typed: boolean } | null {
  const match = /^(?:password|mot de passe)(?:\s+(\d{1,3}))?$/i.exec(query.trim());
  if (!match) return null;
  const length = match[1] ? Number(match[1]) : 16;
  return { length: Math.min(MAX_PASSWORD, Math.max(MIN_PASSWORD, length)), typed: match[1] !== undefined };
}

function newPassword(length: number): string {
  for (;;) {
    let password = '';
    while (password.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
        // Bytes past the last full round are skipped, so every character is equally likely.
        if (byte < 256 - (256 % PASSWORD_CHARS.length) && password.length < length) {
          password += PASSWORD_CHARS[byte % PASSWORD_CHARS.length];
        }
      }
    }
    if (PASSWORD_SETS.every((set) => [...password].some((c) => set.includes(c)))) return password;
  }
}

const made = new Map<number, string>();

/** The same password for as long as the launcher is open, so it doesn't change while shown. */
export function passwordOf(length: number): string {
  const password = made.get(length) ?? newPassword(length);
  made.set(length, password);
  return password;
}

export function forgetPasswords(): void {
  made.clear();
}
