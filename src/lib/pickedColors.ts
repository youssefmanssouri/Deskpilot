const STORAGE_KEY = 'deskpilot.colors';
const MAX_COLORS = 5;

/** The last colours picked from the screen, newest first. Kept on this PC only. */
export function pickedColors(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((c) => typeof c === 'string' && /^#[0-9A-F]{6}$/.test(c)).slice(0, MAX_COLORS) : [];
  } catch {
    return [];
  }
}

export function rememberColor(color: string): void {
  const list = [color, ...pickedColors().filter((c) => c !== color)].slice(0, MAX_COLORS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage can be unavailable; the colour is copied all the same.
  }
}
