/** The chat with Pip. It lives in memory only, so it is gone when DeskPilot closes. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { getLanguage, t } from './i18n';
import { deskpilotApi, IpcError, type NavigableView, type SettingsDto } from './ipc';
import { GUIDE, searchGuide, type GuideTopic } from './pipGuide';
import { isTauriRuntime, onTauriEvent, SETTINGS_CHANGED_EVENT } from './tauriEnv';

export interface PipMessage {
  id: number;
  from: 'user' | 'pip';
  text: string;
  steps?: string[];
  view?: NavigableView;
  /** Other questions that may have been meant. */
  related?: string[];
  /** Why there is no online answer. */
  note?: string;
  isOnline?: boolean;
}

interface Chat {
  messages: readonly PipMessage[];
  isBusy: boolean;
}

const KEEP = 40;
const listeners = new Set<() => void>();
let chat: Chat = { messages: [], isBusy: false };
let nextId = 1;
/** Clearing starts a new chat, so a late answer does not land in it. */
let round = 0;

function update(next: Chat) {
  chat = next;
  listeners.forEach((notify) => notify());
}

function add(message: Omit<PipMessage, 'id'>, isBusy: boolean) {
  update({ messages: [...chat.messages, { ...message, id: nextId++ }].slice(-KEEP), isBusy });
}

export const guideText = (pair: readonly [string, string]) => pair[getLanguage() === 'fr' ? 1 : 0];

export function topicById(id: string): GuideTopic | undefined {
  return GUIDE.find((topic) => topic.id === id);
}

function fromGuide(question: string): Omit<PipMessage, 'id'> {
  const [best, ...others] = searchGuide(question);
  if (!best)
    return {
      from: 'pip',
      text: t('I don’t find that in my guide. Try other words, or write to {0}.', 'manssouriyoussef33@gmail.com'),
    };
  return {
    from: 'pip',
    text: guideText(best.answer),
    steps: best.steps?.map(guideText),
    view: best.view,
    related: others.slice(0, 3).map((topic) => guideText(topic.question)),
  };
}

export async function askPip(question: string, isOnline: boolean): Promise<void> {
  const text = question.trim();
  if (!text || chat.isBusy) return;
  const mine = round;
  const history = chat.messages.slice(-6).map((m) => ({ role: m.from === 'user' ? ('user' as const) : ('assistant' as const), text: m.text }));
  add({ from: 'user', text }, isOnline);
  if (!isOnline) return add(fromGuide(text), false);
  let reply: Omit<PipMessage, 'id'>;
  try {
    const { answer, view } = await deskpilotApi.askPip(text, history, getLanguage());
    reply = { from: 'pip', text: answer, view: view ?? undefined, isOnline: true };
  } catch (err) {
    reply = { ...fromGuide(text), note: `${t(IpcError.fromResponse(err).message)} ${t('This is from the guide on this PC.')}` };
  }
  if (mine === round) add(reply, false);
}

export function clearChat(): void {
  round++;
  update({ messages: [], isBusy: false });
}

export function usePipChat(): Chat {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => chat,
  );
}

export interface AskPipChoice {
  isShown: boolean;
  isOnline: boolean;
}

/** Whether the page is shown and where answers come from. Follows the settings. */
export function useAskPipChoice(): AskPipChoice {
  const [choice, setChoice] = useState<AskPipChoice>({ isShown: true, isOnline: false });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const read = (s: SettingsDto | null) => s && setChoice({ isShown: s.askPip !== false, isOnline: s.askPipOnline === true });
    deskpilotApi.getSettings().then(read).catch(() => {});
    return onTauriEvent<SettingsDto>(SETTINGS_CHANGED_EVENT, read);
  }, []);
  return choice;
}
