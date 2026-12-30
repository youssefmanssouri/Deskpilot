import type { LaunchHistoryEntryDto } from '../lib/ipc';

const MS_PER_HOUR = 3_600_000;
const WEEK_HOURS = 7 * 24;

export interface WeekStats {
  flights: number;
  /** A moment on the day with the most flights. */
  busiestDay: Date | null;
  mostOpened: string | null;
}

/** Adds up the launches of the last seven days. Days are those of this PC's time zone. */
export function getWeekStats(history: LaunchHistoryEntryDto[], now: Date): WeekStats {
  const thisHour = Math.floor(now.getTime() / MS_PER_HOUR);
  const days = new Map<string, { when: Date; count: number }>();
  let flights = 0;
  let mostOpened: { name: string; count: number } | null = null;
  for (const entry of history) {
    let count = 0;
    for (const [hour, times] of entry.week ?? []) {
      if (hour > thisHour || thisHour - hour >= WEEK_HOURS) continue;
      count += times;
      const when = new Date(hour * MS_PER_HOUR);
      const day = days.get(when.toDateString()) ?? { when, count: 0 };
      day.count += times;
      days.set(when.toDateString(), day);
    }
    flights += count;
    if (count > (mostOpened?.count ?? 0)) mostOpened = { name: entry.displayName, count };
  }
  const busiest = [...days.values()].sort((a, b) => b.count - a.count || b.when.getTime() - a.when.getTime())[0];
  return { flights, busiestDay: busiest?.when ?? null, mostOpened: mostOpened?.name ?? null };
}
