import type { ApplicationDto, DriveMetricsDto, LaunchHistoryEntryDto, ProcessDto } from '../lib/ipc';
import { t } from '../lib/i18n';
import { canLaunch } from './launchPolicy';
import type { ProcessFocus } from './ProcessMonitor';
import type { PipMood } from './pipRules';
import { formatBytes } from './SystemMonitor';

/** Pip warns about drives at or above this usage ("Needs attention" already lists them from 75%). */
export const ALMOST_FULL_DRIVE_PERCENT = 90;

/** The drive that "Free up space" can help with: temporary files and personal folders are there. */
export function isWindowsDrive(drive: DriveMetricsDto): boolean {
  return /^c:/i.test(drive.rootPath);
}

/** A program must use at least this much before Pip names it. */
const MIN_CPU_TENTHS = 150;
const MIN_MEMORY_BYTES = 500 * 1024 * 1024;

/** Windows itself: naming these would not help anyone. */
const SYSTEM_PROCESSES = new Set(['', 'system', 'system idle process', '[system process]', 'idle', 'registry', 'memory compression', 'memcompression', 'secure system', 'vmmem', 'svchost.exe']);

const FRIENDLY_NAMES: Readonly<Record<string, string>> = {
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'firefox.exe': 'Firefox',
  'code.exe': 'Visual Studio Code',
  'explorer.exe': 'Windows Explorer',
  'msmpeng.exe': 'Windows Security',
  'winword.exe': 'Word',
  'excel.exe': 'Excel',
  'ms-teams.exe': 'Microsoft Teams',
};

export function friendlyProcessName(name: string): string {
  const known = FRIENDLY_NAMES[name.toLowerCase()];
  if (known) return known;
  const base = name.replace(/\.exe$/i, '');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** The program using the most processor time or memory, with all its processes added up. */
export function findHeaviestProgram(
  processes: ProcessDto[],
  sortBy: ProcessFocus['sortBy']
): ProcessFocus | null {
  const totals = new Map<string, { name: string; amount: number }>();
  for (const p of processes) {
    const key = p.name.toLowerCase();
    const amount = sortBy === 'memory' ? p.workingSetBytes : p.cpuPercentTenths;
    if (!amount || p.pid === 0 || SYSTEM_PROCESSES.has(key)) continue;
    const total = totals.get(key) ?? { name: p.name, amount: 0 };
    total.amount += amount;
    totals.set(key, total);
  }
  let top: { name: string; amount: number } | null = null;
  for (const total of totals.values()) if (!top || total.amount > top.amount) top = total;
  const minimum = sortBy === 'memory' ? MIN_MEMORY_BYTES : MIN_CPU_TENTHS;
  return top && top.amount >= minimum ? { name: top.name, sortBy } : null;
}

/** Sittings needed around the current hour, and their share of all sittings, to call it a habit. */
const HABIT_SITTINGS = 3;
const HABIT_SHARE = 0.4;
/** Not suggested again this soon after it was opened. Matches the backend's sitting length. */
export const SITTING_MS = 6 * 3_600_000;

/** The app usually opened around this hour, if there is a clear habit. */
export function findUsualApp(
  history: LaunchHistoryEntryDto[],
  applications: ApplicationDto[],
  now: Date
): LaunchHistoryEntryDto | null {
  const launchable = new Set(applications.filter(canLaunch).map((a) => a.id));
  const hour = now.getUTCHours();
  let best: { entry: LaunchHistoryEntryDto; nearby: number } | null = null;
  for (const entry of history) {
    const counts = entry.hourCounts;
    if (counts?.length !== 24 || !launchable.has(entry.applicationId)) continue;
    if (now.getTime() - entry.launchedAtMs < SITTING_MS) continue;
    const nearby = counts[(hour + 23) % 24] + counts[hour] + counts[(hour + 1) % 24];
    const total = counts.reduce((a, b) => a + b, 0);
    if (nearby < HABIT_SITTINGS || nearby / total < HABIT_SHARE) continue;
    if (!best || nearby > best.nearby) best = { entry, nearby };
  }
  return best?.entry ?? null;
}

export interface PipTip {
  /** Remembered when the tip is dismissed, until DeskPilot closes. */
  key: string;
  text: string;
  actionLabel: string;
  action: () => void;
}

/** The most useful thing Pip can say now: what slows the PC down, a full drive, then a habit. */
export function getPipTip(input: {
  mood: PipMood;
  heaviest: ProcessFocus | null;
  drives: DriveMetricsDto[];
  usualApp: LaunchHistoryEntryDto | null;
  dismissed: ReadonlySet<string>;
  onShowProcess: (focus: ProcessFocus) => void;
  onShowSystem: () => void;
  onFreeSpace: () => void;
  onOpenApp: (applicationId: string) => void;
}): PipTip | null {
  const { mood, heaviest, usualApp } = input;
  const tips: PipTip[] = [];
  if (heaviest && (mood === 'hot' || mood === 'heavy')) {
    const name = friendlyProcessName(heaviest.name);
    tips.push({
      key: `${mood}:${heaviest.name.toLowerCase()}`,
      text:
        mood === 'hot'
          ? t('Phew! {0} is keeping the processor busy.', name)
          : t('Heavy cargo! {0} is using the most memory.', name),
      actionLabel: t('Show me'),
      action: () => input.onShowProcess(heaviest),
    });
  }
  const fullest = input.drives
    .filter((d) => d.usedPercent >= ALMOST_FULL_DRIVE_PERCENT)
    .sort((a, b) => b.usedPercent - a.usedPercent);
  for (const drive of fullest) {
    const canFree = isWindowsDrive(drive);
    tips.push({
      key: `drive:${drive.rootPath}`,
      text: t('Drive {0} is almost full: {1} left.', drive.rootPath.replace(/\\$/, ''), formatBytes(drive.availableBytes)),
      actionLabel: canFree ? t('Free up space') : t('Show me'),
      action: canFree ? input.onFreeSpace : input.onShowSystem,
    });
  }
  // A busy PC is a bad moment to suggest opening more.
  if (usualApp && mood !== 'hot' && mood !== 'heavy') {
    tips.push({
      key: `usual:${usualApp.applicationId}`,
      text: t('You usually open {0} around now.', usualApp.displayName),
      actionLabel: t('Open it'),
      action: () => input.onOpenApp(usualApp.applicationId),
    });
  }
  return tips.find((tip) => !input.dismissed.has(tip.key)) ?? null;
}
