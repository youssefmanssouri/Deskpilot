// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLanguage } from '../../lib/i18n';
import { convert } from '../convert';
import { loadEmoji, searchEmoji, emojiQuery } from '../emoji';
import { qrCells } from '../QrPanel';
import { dateAnswer, forgetPasswords, passwordOf, passwordQuery, worldClock } from '../timeTools';
import { formatDuration, parseTimer } from '../timers';
import { matchLayouts } from '../windowLayouts';

beforeEach(() => {
  // As on a PC in English; "vitest" runs with the zone of the machine.
  vi.stubGlobal('navigator', { ...navigator, language: 'en-GB' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  applyLanguage('en');
});

describe('conversions', () => {
  const first = (query: string) => convert(query)?.[0].text;
  it('answers what was asked, then others that are easy to read', () => {
    expect(convert('10 km in miles')?.map((c) => c.text)).toEqual(['6.2137 miles', '10,000 metres', '10,936 yards']);
    expect(convert('10 km in miles')?.[0]).toMatchObject({ from: '10 kilometres', copy: '6.2137' });
  });
  it.each([
    ['2 GB in MB', '2,048 MB'],
    ['70 kg in lb', '154.32 pounds'],
    ['30 °C in °F', '86 °F'],
    ['-40 f to c', '-40 °C'],
    ['0 c in kelvin', '273.15 K'],
    ['90 min in hours', '1.5 hours'],
    ['10 in in cm', '25.4 centimetres'],
    ['1 mile in km', '1.6093 kilometres'],
    ['1,000.5 g in kg', '1.0005 kilograms'],
    ['100 km/h in mph', '62.137 mph'],
    ['60 min in h', '1 hour'],
    ['3 mm in km', '0.000003 kilometres'],
  ])('%s', (query, answer) => expect(first(query)).toBe(answer));
  it.each(['10 km', 'km in miles', '10 km in kg', '10 km in km', '10 apples in pears', '10 usd in eur', 'time in tokyo'])(
    'is not a conversion: %s',
    (query) => expect(convert(query)).toBeNull()
  );
  it('understands French', () => {
    applyLanguage('fr');
    expect(first('1,5 mètre en centimètres')).toBe('150 centimètres');
    expect(first('2 Go en Mo')).toMatch(/^2\s048 Mo$/);
    expect(first('90 min en heures')).toBe('1,5 heure');
  });
});

describe('time and dates', () => {
  const now = new Date(2026, 11, 30, 15, 42);
  it('tells the time in a city or country, even while it is being typed', () => {
    const utc = new Date(Date.UTC(2026, 11, 30, 14, 42));
    // English follows the clock of the PC, which may be "11:42 PM".
    expect(worldClock('time in tokyo', utc)?.name).toMatch(/^(23:42|11:42 PM) in Tokyo$/);
    expect(worldClock('time in tokyo', utc)?.meta).toMatch(/^Wednesday, /);
    expect(worldClock('time in nowhereville', utc)).toBeNull();
    applyLanguage('fr');
    const french = (place: string) => worldClock(`heure à ${place}`, utc)?.name;
    expect(french('Séoul')).toBe('23:42, Séoul');
    expect(french('jap')).toBe('23:42, Japan');
    expect(french('mumbai')).toBe('20:12, Mumbai');
    expect(french('lyon')).toBe('15:42, Lyon');
    expect(french('pago pago')).toBe('03:42, Pago Pago');
  });
  it.each([
    ['days until 14 july', '196 days', 'Wednesday, 14 July 2027'],
    ['days until 31 december', '1 day', 'Thursday, 31 December 2026'],
    ['days until christmas', '360 days', 'Saturday, 25 December 2027'],
    ['days until 1 jan 2026', '363 days ago', 'Thursday, 1 January 2026'],
    ['days since 1 november', '59 days', 'Sunday, 1 November 2026'],
    ['days until 29 feb', '426 days', 'Tuesday, 29 February 2028'],
    ['today + 45 days', '13 February 2027', 'Saturday'],
    ['today - 2 weeks', '16 December 2026', 'Wednesday'],
    ['31 january + 1 month', '28 February 2027', 'Sunday'],
    ['jours avant le 14 juillet', '196 days', 'Wednesday, 14 July 2027'],
  ])('%s', (query, name, meta) => expect(dateAnswer(query, now)).toEqual({ name, meta }));
  it.each(['days until 31 february', 'days until someday', 'today + 5 apples', 'today', '5 + 3 days', 'today + 99999 years'])(
    'has no answer for %s',
    (query) => expect(dateAnswer(query, now)).toBeNull()
  );
});

describe('passwords', () => {
  it('has every kind of character, and stays the same until it is forgotten', () => {
    expect(passwordQuery('password 20')).toEqual({ length: 20, typed: true });
    expect(passwordQuery('password')).toEqual({ length: 16, typed: false });
    expect(passwordQuery('password 2')?.length).toBe(8);
    expect(passwordQuery('password manager')).toBeNull();
    const password = passwordOf(20);
    expect(password).toHaveLength(20);
    for (const kind of [/[a-z]/, /[A-Z]/, /[2-9]/, /[^a-zA-Z0-9]/]) expect(password).toMatch(kind);
    expect(passwordOf(20)).toBe(password);
    forgetPasswords();
    expect(passwordOf(20)).not.toBe(password);
  });
});

describe('timers', () => {
  it.each([
    ['timer 10 min tea', 600, 'tea'],
    ['timer 10 tea', 600, 'tea'],
    ['timer 10', 600, ''],
    ['timer 90s', 90, ''],
    ['timer 1h30 call the bank', 5400, 'call the bank'],
    ['timer 1 h 5 min for stretch', 3900, 'stretch'],
    ['timer 1 min 30 s eggs', 90, 'eggs'],
    ['timer 1.5 hours', 5400, ''],
    ['timer 10 min 2 eggs', 600, '2 eggs'],
    ['minuteur 5 minutes thé', 300, 'thé'],
    ['timer', null, ''],
    ['timer tea', null, ''],
    ['timer 25 hours', null, ''],
    ['timer 0', null, ''],
  ])('%s', (query, seconds, label) => expect(parseTimer(query)).toEqual({ seconds, label }));
  it('writes durations', () => {
    expect([600, 3900, 1450, 45, 7200].map(formatDuration)).toEqual(['10 min', '1 h 05 min', '24 min 10 s', '45 s', '2 h']);
    expect(parseTimer('timertea')).toBeNull();
  });
});

describe('emoji', () => {
  it('finds them by name and by feeling, in both languages', async () => {
    const list = await loadEmoji();
    const found = (words: string) => searchEmoji(list, words).map((e) => e.char);
    expect(found('happy')).toContain('😀');
    expect(found('rocket')[0]).toBe('🚀');
    expect(found('red heart')[0]).toBe('❤️');
    expect(found('')).toHaveLength(35);
    expect(found('zzzz')).toEqual([]);
    expect(found('fusee')[0]).toBe('🚀');
    applyLanguage('fr');
    expect(searchEmoji(list, 'fusee')[0].name).toBe('fusée');
    expect(emojiQuery(' :Heureux ')).toBe('heureux');
    expect(emojiQuery('a: b')).toBeNull();
  });
});

describe('window layouts and QR codes', () => {
  it('lists the wanted place first', () => {
    expect(matchLayouts('Right')?.[0].id).toBe('right');
    expect(matchLayouts('plein écran')?.[0].id).toBe('full');
    expect(matchLayouts('move')).toHaveLength(9);
    expect(matchLayouts('righ')).toBeNull();
  });
  it('makes a square code, and says when a text is too long', () => {
    const cells = qrCells('https://example.com/é');
    expect(cells).not.toBeNull();
    expect(cells?.length).toBe(cells?.[0].length);
    // The first corner mark.
    expect(cells?.[0].slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
    expect(qrCells('x'.repeat(5000))).toBeNull();
  });
});
