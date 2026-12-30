/** Timers: "timer 10 min tea", and how durations are written. */
import { foldText } from '../components/appSearch';

const MAX_SECONDS = 24 * 3600;
const HOUR = /^(?:h|hr|hrs|hours?|heures?)$/;
const MINUTE = /^(?:m|min|mins|minutes?|mn)$/;
const SECOND = /^(?:s|sec|secs|seconds?|secondes?)$/;

export interface TimerQuery {
  /** Null while no length was typed yet. */
  seconds: number | null;
  label: string;
}

/** Null when the query is not about timers. A number without a unit is in minutes. */
export function parseTimer(query: string): TimerQuery | null {
  const match = /^(?:timers?|minuteurs?)(?:\s+(.*))?$/i.exec(query.trim());
  if (!match) return null;
  let rest = (match[1] ?? '').replace(/^(?:for|de|of)\s+/i, '');
  let seconds = 0;
  let found = false;
  let afterHours = false;
  for (;;) {
    const part = /^(\d{1,5}(?:[.,]\d{1,2})?)\s*([a-zé]*)(?=\s|\d|$)/i.exec(rest);
    if (!part) break;
    const amount = Number(part[1].replace(',', '.'));
    const unit = foldText(part[2]);
    const size = HOUR.test(unit) ? 3600 : MINUTE.test(unit) ? 60 : SECOND.test(unit) ? 1 : null;
    if (size !== null) {
      seconds += amount * size;
      rest = rest.slice(part[0].length).trimStart();
    } else if (!found || afterHours) {
      // "timer 10 tea" and "timer 1h30": minutes. The word belongs to the label.
      seconds += amount * 60;
      rest = rest.slice(part[1].length).trimStart();
    } else break;
    found = true;
    if (size !== 3600) break;
    afterHours = true;
  }
  // Seconds may follow minutes: "timer 1 min 30 s".
  const extra = found && /^(\d{1,2})\s*(?:s|sec|seconds?|secondes?)(?=\s|$)/i.exec(rest);
  if (extra) {
    seconds += Number(extra[1]);
    rest = rest.slice(extra[0].length).trimStart();
  }
  const total = Math.round(seconds);
  const valid = found && total >= 1 && total <= MAX_SECONDS;
  return { seconds: valid ? total : null, label: found ? rest.replace(/^(?:for|pour)\s+/i, '').trim().slice(0, 60) : '' };
}

/** "10 min", "1 h 05 min" or "24 min 10 s". The same in English and French. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  if (h) return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
  if (m) return s ? `${m} min ${String(s).padStart(2, '0')} s` : `${m} min`;
  return `${s} s`;
}
