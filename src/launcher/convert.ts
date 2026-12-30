/** Unit conversions such as "10 km in miles". Works offline, so there are no currencies. */
import { foldText } from '../components/appSearch';
import { getLanguage } from '../lib/i18n';

interface Unit {
  /** One and several, in English and French. A symbol is the same in both. */
  en: [string, string];
  fr: [string, string];
  /** Other ways to write it, without accents. */
  words: string[];
  /** Size in the base unit of its kind. Temperatures have formulas instead. */
  size: number;
}

const unit = (size: number, en: [string, string], fr: [string, string], ...words: string[]): Unit => ({ en, fr, words, size });

const DAY = 86400;
/** Units of one kind can be converted into each other. */
const KINDS: Unit[][] = [
  [
    unit(1000, ['kilometre', 'kilometres'], ['kilomètre', 'kilomètres'], 'km', 'kms', 'kilometer', 'kilometers'),
    unit(1, ['metre', 'metres'], ['mètre', 'mètres'], 'm', 'meter', 'meters'),
    unit(0.01, ['centimetre', 'centimetres'], ['centimètre', 'centimètres'], 'cm', 'centimeter', 'centimeters'),
    unit(0.001, ['millimetre', 'millimetres'], ['millimètre', 'millimètres'], 'mm', 'millimeter', 'millimeters'),
    unit(1609.344, ['mile', 'miles'], ['mile', 'miles'], 'mi'),
    unit(0.9144, ['yard', 'yards'], ['yard', 'yards'], 'yd', 'yds'),
    unit(0.3048, ['foot', 'feet'], ['pied', 'pieds'], 'ft'),
    unit(0.0254, ['inch', 'inches'], ['pouce', 'pouces'], 'in', '"'),
    unit(1852, ['nautical mile', 'nautical miles'], ['mille marin', 'milles marins'], 'nmi'),
  ],
  [
    unit(1000, ['kilogram', 'kilograms'], ['kilogramme', 'kilogrammes'], 'kg', 'kgs', 'kilo', 'kilos'),
    unit(1, ['gram', 'grams'], ['gramme', 'grammes'], 'g'),
    unit(453.59237, ['pound', 'pounds'], ['livre', 'livres'], 'lb', 'lbs'),
    unit(28.349523125, ['ounce', 'ounces'], ['once', 'onces'], 'oz'),
    unit(6350.29318, ['stone', 'stone'], ['stone', 'stones'], 'st'),
    unit(1e6, ['tonne', 'tonnes'], ['tonne', 'tonnes'], 't', 'ton', 'tons'),
    unit(0.001, ['milligram', 'milligrams'], ['milligramme', 'milligrammes'], 'mg'),
  ],
  [
    unit(3600, ['hour', 'hours'], ['heure', 'heures'], 'h', 'hr', 'hrs'),
    unit(60, ['minute', 'minutes'], ['minute', 'minutes'], 'min', 'mins'),
    unit(1, ['second', 'seconds'], ['seconde', 'secondes'], 's', 'sec', 'secs'),
    unit(DAY, ['day', 'days'], ['jour', 'jours'], 'd', 'j'),
    unit(7 * DAY, ['week', 'weeks'], ['semaine', 'semaines'], 'wk'),
    unit(0.001, ['millisecond', 'milliseconds'], ['milliseconde', 'millisecondes'], 'ms'),
  ],
  // As Windows counts file sizes: 1 GB is 1024 MB.
  [
    unit(1024 ** 3, ['GB', 'GB'], ['Go', 'Go'], 'gigabyte', 'gigabytes', 'gigaoctet', 'gigaoctets'),
    unit(1024 ** 2, ['MB', 'MB'], ['Mo', 'Mo'], 'megabyte', 'megabytes', 'megaoctet', 'megaoctets'),
    unit(1024, ['KB', 'KB'], ['Ko', 'Ko'], 'kilobyte', 'kilobytes', 'kilooctet', 'kilooctets'),
    unit(1024 ** 4, ['TB', 'TB'], ['To', 'To'], 'terabyte', 'terabytes', 'teraoctet', 'teraoctets'),
    unit(1, ['byte', 'bytes'], ['octet', 'octets'], 'b', 'o'),
  ],
  [
    unit(1, ['litre', 'litres'], ['litre', 'litres'], 'l', 'liter', 'liters'),
    unit(0.001, ['millilitre', 'millilitres'], ['millilitre', 'millilitres'], 'ml', 'milliliter', 'milliliters'),
    unit(0.01, ['centilitre', 'centilitres'], ['centilitre', 'centilitres'], 'cl', 'centiliter', 'centiliters'),
    unit(3.785411784, ['US gallon', 'US gallons'], ['gallon américain', 'gallons américains'], 'gal', 'gallon', 'gallons'),
    unit(0.2365882365, ['US cup', 'US cups'], ['tasse américaine', 'tasses américaines'], 'cup', 'cups', 'tasse', 'tasses'),
    unit(0.473176473, ['US pint', 'US pints'], ['pinte américaine', 'pintes américaines'], 'pint', 'pints', 'pinte', 'pintes'),
  ],
  [
    unit(1 / 3.6, ['km/h', 'km/h'], ['km/h', 'km/h'], 'kmh', 'kph'),
    unit(0.44704, ['mph', 'mph'], ['mph', 'mph']),
    unit(1, ['m/s', 'm/s'], ['m/s', 'm/s']),
    unit(1852 / 3600, ['knot', 'knots'], ['nœud', 'nœuds'], 'kn', 'kt', 'noeud', 'noeuds'),
  ],
  [
    unit(1, ['m²', 'm²'], ['m²', 'm²'], 'm2', 'sqm'),
    unit(0.09290304, ['sq ft', 'sq ft'], ['pi²', 'pi²'], 'ft2', 'sqft', 'ft²'),
    unit(10000, ['hectare', 'hectares'], ['hectare', 'hectares'], 'ha'),
    unit(4046.8564224, ['acre', 'acres'], ['acre', 'acres']),
    unit(1e6, ['km²', 'km²'], ['km²', 'km²'], 'km2'),
  ],
];

const CELSIUS = unit(0, ['°C', '°C'], ['°C', '°C'], 'c', 'celsius');
const FAHRENHEIT = unit(0, ['°F', '°F'], ['°F', '°F'], 'f', 'fahrenheit');
const KELVIN = unit(0, ['K', 'K'], ['K', 'K'], 'kelvin', 'kelvins');
const TEMPERATURES = [CELSIUS, FAHRENHEIT, KELVIN];

function findUnit(text: string): { unit: Unit; kind: Unit[] } | null {
  const wanted = foldText(text).replace(/^degrees? |^degres? /, '');
  for (const kind of [...KINDS, TEMPERATURES]) {
    const found = kind.find((u) => u.words.includes(wanted) || [...u.en, ...u.fr].some((name) => foldText(name) === wanted));
    if (found) return { unit: found, kind };
  }
  return null;
}

function convertValue(value: number, from: Unit, to: Unit): number {
  if (!TEMPERATURES.includes(from)) return (value * from.size) / to.size;
  const celsius = from === CELSIUS ? value : from === KELVIN ? value - 273.15 : ((value - 32) * 5) / 9;
  return to === CELSIUS ? celsius : to === KELVIN ? celsius + 273.15 : (celsius * 9) / 5 + 32;
}

/** Five digits, but never fewer than the whole part has: 6.2137, 10,936 and 0.00012. */
function formatNumber(value: number, grouping: boolean): string {
  const size = Math.abs(value);
  const whole = size >= 1 ? Math.floor(Math.log10(size)) + 1 : 1;
  const digits =
    size > 0 && size < 1 ? { maximumSignificantDigits: 5 } : { maximumFractionDigits: Math.max(0, 5 - whole) };
  return new Intl.NumberFormat(getLanguage(), { ...digits, useGrouping: grouping }).format(value + 0);
}

function withUnit(value: number, u: Unit): string {
  const number = formatNumber(value, true);
  // One in English is exactly 1; in French anything below 2.
  const isOne = getLanguage() === 'fr' ? Math.abs(value) < 2 : number === '1';
  return `${number} ${u[getLanguage()][isOne ? 0 : 1]}`;
}

/** "1,5" and "1,000.5" both work; a comma before exactly three digits groups them, in English. */
function parseNumber(text: string): number {
  const compact = text.replace(/\s/g, '');
  const grouped = getLanguage() === 'en' && /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(compact);
  return Number(grouped ? compact.replace(/,/g, '') : compact.replace(',', '.'));
}

export interface Conversion {
  id: string;
  /** The answer with its unit. */
  text: string;
  /** What was converted. */
  from: string;
  /** The number alone, for copying. */
  copy: string;
}

/** The asked conversion first, then up to two others that may help. Null when it is not one. */
export function convert(query: string): Conversion[] | null {
  const match = /^(-?\d[\d\s.,]*)\s*(\D.*?)\s+(?:in|to|into|en|as|=)\s+(.+)$/i.exec(query.trim().slice(0, 100));
  if (!match) return null;
  const value = parseNumber(match[1]);
  const from = findUnit(match[2].trim());
  const to = findUnit(match[3].trim());
  if (!Number.isFinite(value) || !from || !to || from.kind !== to.kind || from.unit === to.unit) return null;
  const answer = (target: Unit): Conversion => {
    const result = convertValue(value, from.unit, target);
    return {
      id: target.en[0],
      text: withUnit(result, target),
      from: withUnit(value, from.unit),
      copy: formatNumber(result, false),
    };
  };
  // Others that give a number that is easy to read.
  const others = from.kind
    .filter((u) => u !== from.unit && u !== to.unit)
    .filter((u) => {
      const size = Math.abs(convertValue(value, from.unit, u));
      return size >= 0.1 && size < 1e6;
    });
  return [to.unit, ...others.slice(0, 2)].map(answer);
}
