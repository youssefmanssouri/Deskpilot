import { useSyncExternalStore } from 'react';
import { t } from '../lib/i18n';
import type { PipOutfit } from '../lib/ipc';
import type { SkyPeriod } from '../lib/sky';

/** Decorative only, so it is kept in this window's storage and not in the settings file. */
const STORAGE_KEY = 'deskpilot.pip';
const listeners = new Set<() => void>();

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

let enabled = readEnabled();

export function setPipEnabled(next: boolean): void {
  enabled = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off');
  } catch {
    // Storage can be unavailable; the choice still applies for this session.
  }
  listeners.forEach((notify) => notify());
}

export function usePipEnabled(): boolean {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => enabled,
    () => true
  );
}

export type PipMood = 'calm' | 'takeoff' | 'promoted' | 'hot' | 'heavy' | 'asleep';

export const HOT_CPU_PERCENT = 80;
export const HEAVY_MEMORY_PERCENT = 90;
/** Samples averaged for the "hot" mood, so one short spike does not trigger it. */
const HOT_SAMPLES = 3;

export function getPipMood(input: {
  launching: boolean;
  justLaunched: boolean;
  flights: number;
  cpuHistory: number[];
  memoryPercent: number | null;
  period: SkyPeriod;
}): PipMood {
  if (input.justLaunched && RANK_FLIGHTS.slice(1).includes(input.flights)) return 'promoted';
  if (input.launching || input.justLaunched) return 'takeoff';
  const last = input.cpuHistory.slice(-HOT_SAMPLES);
  if (last.length === HOT_SAMPLES && last.reduce((a, b) => a + b, 0) / HOT_SAMPLES >= HOT_CPU_PERCENT) return 'hot';
  if (input.memoryPercent !== null && input.memoryPercent >= HEAVY_MEMORY_PERCENT) return 'heavy';
  return input.period === 'night' ? 'asleep' : 'calm';
}

/** Flights (apps opened from DeskPilot) needed for each rank, lowest first. */
export const RANK_FLIGHTS = [0, 10, 50, 200, 1000];

/** Flights that unlock each outfit, in the order they are shown. */
export const OUTFITS: { id: PipOutfit; name: string; flights: number }[] = [
  { id: 'aviator', name: 'Aviator', flights: 0 },
  { id: 'party', name: 'Party', flights: 5 },
  { id: 'captain', name: 'Captain', flights: 25 },
  { id: 'winter', name: 'Winter', flights: 50 },
  { id: 'royal', name: 'Royal', flights: 150 },
  { id: 'astronaut', name: 'Astronaut', flights: 300 },
];

export interface PilotRank {
  /** 0 for the first rank; also the number of stripes on the badge. */
  level: number;
  /** Flights left until the next rank, or null at the top. */
  toNext: number | null;
}

export function getPilotRank(flights: number): PilotRank {
  const level = RANK_FLIGHTS.filter((needed) => flights >= needed).length - 1;
  const next = RANK_FLIGHTS[level + 1];
  return { level, toNext: next === undefined ? null : next - flights };
}

export function rankName(level: number): string {
  return [t('Cadet'), t('Pilot'), t('Captain'), t('Ace'), t('Legend')][level];
}

export function moodText(mood: PipMood, period: SkyPeriod, level: number): string {
  switch (mood) {
    case 'takeoff':
      return t('And we have takeoff!');
    case 'promoted':
      return t('New rank: {0}!', rankName(level));
    case 'hot':
      return t('Phew! The processor is working hard.');
    case 'heavy':
      return t('Heavy cargo today. Memory is almost full.');
    case 'asleep':
      return t('Zzz… Pip is asleep. Night flights still welcome.');
    case 'calm':
      if (period === 'morning') return t('Coffee done. Ready for takeoff.');
      if (period === 'evening') return t('Beautiful sunset up here.');
      return t('Clear skies. Smooth flying.');
  }
}

/** What Pip says when clicked, in order. */
export function pokeLines(): string[] {
  return [
    t('Barrel roll!'),
    t('Hey, that tickles!'),
    t('Did you know? The launcher can do maths. Try 12*7.'),
    t('This is your co-pilot speaking. You are doing great.'),
    t('Pin your favourites and they stay right here on Home.'),
  ];
}
