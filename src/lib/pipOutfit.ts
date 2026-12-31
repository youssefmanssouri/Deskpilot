import { useSyncExternalStore } from 'react';
import type { PipOutfit } from './ipc';

let outfit: PipOutfit = 'aviator';
const listeners = new Set<() => void>();

/** What Pip wears in this window. Follows the settings. */
export function applyPipOutfit(next: PipOutfit | undefined): void {
  if (!next || next === outfit) return;
  outfit = next;
  listeners.forEach((notify) => notify());
}

export function usePipOutfit(): PipOutfit {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => outfit
  );
}
