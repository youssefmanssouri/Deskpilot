import { afterEach, describe, expect, it } from 'vitest';
import { applyLanguage } from '../../lib/i18n';
import { parseReminder, reminderTime } from '../reminders';

// A Wednesday, 10:00.
const now = new Date(2026, 11, 30, 10, 0).getTime();
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();
const parse = (text: string) => parseReminder(text, now);

afterEach(() => applyLanguage('en'));

describe('parseReminder', () => {
  it.each([
    ['remind me tomorrow at 6pm call mum', at(12, 31, 18), 'call mum'],
    ['remind me to call mum tomorrow at 6pm', at(12, 31, 18), 'call mum'],
    ['remind me at 6pm tomorrow to call mum', at(12, 31, 18), 'call mum'],
    ['remind me in 10 min tea', now + 600000, 'tea'],
    ['remind me in an hour to stretch', now + 3600000, 'stretch'],
    ['reminder 9:30 stand-up', at(12, 31, 9, 30), 'stand-up'],
    ['remind me at 11am dentist', at(12, 30, 11), 'dentist'],
    ['remind me at 6 cook', at(12, 30, 18), 'cook'],
    ['remind me friday pay the electricity bill', at(1, 1, 9, 0, 2027), 'pay the electricity bill'],
    ['remind me on 12 march at noon birthday', at(3, 12, 12, 0, 2027), 'birthday'],
    ['remind me march 12 birthday', at(3, 12, 9, 0, 2027), 'birthday'],
    ['remind me tonight film', at(12, 30, 20), 'film'],
    ['rappelle-moi demain à 18h d’appeler maman', at(12, 31, 18), 'appeler maman'],
    ['rappelle-moi de payer le loyer vendredi à 8h30', at(1, 1, 8, 30, 2027), 'payer le loyer'],
    ['rappel dans 20 min thé vert', now + 1200000, 'thé vert'],
  ])('%s', (query, dueAtMs, text) => {
    expect(parse(query)).toEqual({ dueAtMs, repeat: 'never', text });
  });

  it('repeats', () => {
    expect(parse('remind me every monday at 8pm take the bins out')).toEqual({
      dueAtMs: at(1, 4, 20, 0, 2027),
      repeat: 'weekly',
      text: 'take the bins out',
    });
    expect(parse('remind me every day at 9 vitamins')).toEqual({ dueAtMs: at(12, 31, 9), repeat: 'daily', text: 'vitamins' });
    expect(parse('rappelle-moi tous les lundis à 20h poubelles')?.repeat).toBe('weekly');
  });

  it('needs a time that is still to come', () => {
    expect(parse('remind')?.dueAtMs).toBeNull();
    expect(parse('remind me call mum')).toMatchObject({ dueAtMs: null, text: 'call mum' });
    expect(parse('remind me today at 8am run')?.dueAtMs).toBeNull();
    expect(parse('remind me 31 february x')?.dueAtMs).toBeNull();
    expect(parse('note buy milk')).toBeNull();
    // Numbers of the text itself stay in it.
    expect(parse('remind me tomorrow buy 6 eggs')).toMatchObject({ dueAtMs: at(12, 31, 9), text: 'buy 6 eggs' });
  });
});

describe('reminderTime', () => {
  it('says when in plain words', () => {
    applyLanguage('en');
    const say = (dueAtMs: number, repeat: 'never' | 'daily' | 'weekly' = 'never') => reminderTime({ dueAtMs, repeat }, now);
    expect(say(at(12, 31, 18))).toMatch(/^Tomorrow at /);
    expect(say(at(1, 1, 9, 0, 2027))).toMatch(/^Friday at /);
    expect(say(at(1, 4, 20, 0, 2027), 'weekly')).toMatch(/^Every Monday at /);
    expect(say(at(3, 12, 9, 0, 2027))).toMatch(/2027 at /);
    applyLanguage('fr');
    expect(say(at(12, 31, 18))).toMatch(/^Demain à /);
  });
});
