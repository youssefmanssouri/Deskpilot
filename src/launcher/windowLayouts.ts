/**
 * Places the launcher can move a window to. Only the ID is sent to the backend, which works out
 * the place (`src-tauri/src/core/window_layout.rs`); a Rust test keeps the two lists identical,
 * so keep one entry per line, starting with its ID.
 */
import { foldText } from '../components/appSearch';
import { t } from '../lib/i18n';

export interface WindowLayout {
  id: string;
  label: string;
  /** Words that find it, in English and French, separated by commas. */
  words: string;
  /** Where the window is in the small drawing of the screen: a CSS `inset`. */
  inset: string;
}

export const WINDOW_LAYOUTS: WindowLayout[] = [
  { id: 'left', label: 'Left half', words: 'left,left half,gauche,moitie gauche', inset: '0 50% 0 0' },
  { id: 'right', label: 'Right half', words: 'right,right half,droite,moitie droite', inset: '0 0 0 50%' },
  { id: 'top', label: 'Top half', words: 'top,top half,haut,moitie haute', inset: '0 0 50% 0' },
  { id: 'bottom', label: 'Bottom half', words: 'bottom,bottom half,bas,moitie basse', inset: '50% 0 0 0' },
  { id: 'center', label: 'Centre', words: 'center,centre,centrer,middle,milieu', inset: '14% 18%' },
  { id: 'full', label: 'Full screen', words: 'full,full screen,fullscreen,maximize,maximise,plein ecran,agrandir', inset: '0' },
  { id: 'left-third', label: 'Left third', words: 'left third,tiers gauche', inset: '0 66.6% 0 0' },
  { id: 'right-third', label: 'Right third', words: 'right third,tiers droit', inset: '0 0 0 66.6%' },
  { id: 'next-screen', label: 'Next screen', words: 'next screen,other screen,ecran suivant,autre ecran', inset: '10% -20% 10% 60%' },
];

/** "move" lists every place; the words of a place list it first. Null for other queries. */
export function matchLayouts(query: string): WindowLayout[] | null {
  const text = foldText(query).trim().replace(/\s+/g, ' ');
  if (text === 'move' || text === 'move window' || text === 'deplacer') return WINDOW_LAYOUTS;
  const match = WINDOW_LAYOUTS.find((l) => l.words.split(',').includes(text) || foldText(t(l.label)) === text);
  return match ? [match, ...WINDOW_LAYOUTS.filter((l) => l !== match)] : null;
}
