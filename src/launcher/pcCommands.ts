/**
 * PC commands of the launcher. Only the ID is sent to the backend, which decides what it does
 * (`src-tauri/src/core/pc_commands.rs`); a Rust test keeps the two lists identical, so keep one
 * entry per line, starting with its ID.
 */
import { foldText } from '../components/appSearch';
import { t } from '../lib/i18n';

/** Question shown before a command that closes apps or deletes something. */
export interface Confirmation {
  title: string;
  detail: string;
}

export interface PcCommand {
  id: string;
  label: string;
  /** Extra words that also find this command, in English and French. */
  keywords: string;
  /** Path of its 24 x 24 line icon. */
  icon: string;
  confirm?: Confirmation;
}

const APPS_CLOSE = 'Windows will close your apps. If something isn’t saved, Windows lets you go back and save it.';

export const PC_COMMANDS: PcCommand[] = [
  { id: 'lock', label: 'Lock', keywords: 'verrouiller bloquer', icon: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3' },
  { id: 'sleep', label: 'Sleep', keywords: 'suspend veille dormir', icon: 'M20 14A8.5 8.5 0 0 1 10 4a8.5 8.5 0 1 0 10 10z' },
  { id: 'restart', label: 'Restart', keywords: 'reboot redemarrer', icon: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5', confirm: { title: 'Restart this PC?', detail: APPS_CLOSE } },
  { id: 'shut-down', label: 'Shut down', keywords: 'shutdown power off turn off eteindre arreter', icon: 'M12 3v9M6.5 7a8 8 0 1 0 11 0', confirm: { title: 'Shut down this PC?', detail: APPS_CLOSE } },
  { id: 'sign-out', label: 'Sign out', keywords: 'log out logout log off logoff deconnecter deconnexion', icon: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9', confirm: { title: 'Sign out of Windows?', detail: APPS_CLOSE } },
  { id: 'mute', label: 'Mute or unmute sound', keywords: 'mute unmute silence volume couper son muet', icon: 'M4 10v4h4l5 4V6L8 10zM17 10l4 4M21 10l-4 4' },
  { id: 'empty-bin', label: 'Empty recycle bin', keywords: 'empty trash recycle vider corbeille', icon: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', confirm: { title: 'Empty the recycle bin?', detail: 'Everything in it is deleted for good.' } },
];

const MIN_QUERY_CHARS = 3;

/** "pc" alone lists every command, "pc re" the ones that match "re". */
export function isPcQuery(query: string): boolean {
  return /^pc(\s|$)/i.test(query.trim());
}

/**
 * Commands for a query. Without "pc" in front, at least three letters are needed and every typed
 * word must start a word of the label or keywords. `exact` is true when a label was typed in full.
 */
export function matchPcCommands(query: string): { commands: PcCommand[]; exact: boolean } {
  const listed = isPcQuery(query);
  const text = foldText(listed ? query.trim().slice(2) : query).trim();
  if (listed && !text) return { commands: PC_COMMANDS, exact: true };
  if (!listed && text.length < MIN_QUERY_CHARS) return { commands: [], exact: false };
  const words = text.split(/\s+/);
  const commands = PC_COMMANDS.filter((command) => {
    const own = foldText(`${t(command.label)} ${command.label} ${command.keywords}`).split(/\s+/);
    return words.every((word) => own.some((o) => o.startsWith(word)));
  });
  const exact = listed || commands.some((c) => foldText(t(c.label)) === text || foldText(c.label) === text);
  return { commands, exact };
}
