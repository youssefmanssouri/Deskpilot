import { getLanguage, t } from '../lib/i18n';

/** "48m" or "2h 05m". Less than a minute is "<1m". */
export function formatScreenTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return seconds > 0 ? t('<1m') : t('{0}m', 0);
  if (minutes < 60) return t('{0}m', minutes);
  return t('{0}h {1}m', Math.floor(minutes / 60), String(minutes % 60).padStart(2, '0'));
}

/** Short names of the last seven days, today last. */
export function weekDayNames(today: Date = new Date()): string[] {
  const name = new Intl.DateTimeFormat(getLanguage(), { weekday: 'short' });
  return Array.from({ length: 7 }, (_, i) =>
    // By the calendar, because a day is not always 24 hours long.
    name.format(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i, 12))
  );
}

/** What Pip, who thinks in flights, says about a week with an app. */
export function pipOnScreenTime(weekSeconds: number): string {
  const hours = weekSeconds / 3600;
  if (hours >= 45) return t('You could have flown around the world.');
  if (hours >= 14) return t('Longer than a flight from Paris to Tokyo.');
  if (hours >= 8.5) return t('Longer than a flight from Paris to New York.');
  if (hours >= 2.25) return t('Longer than a flight from Paris to Rome.');
  return t('Just a short hop this week.');
}
