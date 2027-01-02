import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { askPip, guideText, topicById, usePipChat, type PipMessage } from '../lib/askPip';
import { t } from '../lib/i18n';
import type { NavigableView } from '../lib/ipc';
import { FIRST_QUESTIONS } from '../lib/pipGuide';
import { PipPlane } from './PipPlane';
import './CareViews.css';
import './AskPipView.css';

const MAX_QUESTION = 500;

function pageName(view: NavigableView): string {
  const names: Partial<Record<NavigableView, string>> = {
    home: t('Home'),
    applications: t('Apps'),
    files: t('Files'),
    processes: t('Processes'),
    system: t('System'),
    security: t('Security'),
    battery: t('Battery'),
    settings: t('Settings'),
  };
  return names[view] ?? t('Home');
}

interface AskPipViewProps {
  isOnline: boolean;
  onShow: (view: NavigableView) => void;
}

/** Questions about DeskPilot, answered from the guide on this PC or online if the user chose that. */
export function AskPipView({ isOnline, onShow }: AskPipViewProps) {
  const { messages, isBusy } = usePipChat();
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, isBusy]);

  const ask = (question: string) => {
    if (isBusy || !question.trim()) return;
    setText('');
    void askPip(question, isOnline);
    input.current?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(text);
  };
  const answer = (m: PipMessage) => (
    <div key={m.id} className={`ask-message ask-${m.from}`}>
      <span className="visually-hidden">{m.from === 'user' ? t('You asked:') : t('Pip:')}</span>
      {m.note && <small className="ask-note">{m.note}</small>}
      <p>{m.text}</p>
      {m.steps && (
        <ol>
          {m.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {(m.view || Boolean(m.related?.length)) && (
        <div className="ask-actions">
          {m.view && (
            <button type="button" className="settings-button primary" onClick={() => onShow(m.view!)}>
              {t('Open {0}', pageName(m.view))}
            </button>
          )}
          {m.related?.map((question) => (
            <button key={question} type="button" className="settings-button" onClick={() => ask(question)}>
              {question}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="ask-view">
      <section className="ask-hero" aria-labelledby="ask-title">
        <span className="ask-pip-art" aria-hidden="true">
          <PipPlane mood="calm" />
        </span>
        <div>
          <h2 id="ask-title">{t('Hi, I’m Pip. What’s unclear?')}</h2>
          <p>{isOnline ? t('I know every part of DeskPilot. Ask in any language.') : t('I know every part of DeskPilot. Ask in English or French.')}</p>
        </div>
      </section>

      <div className="ask-chat" ref={list} role="log" aria-label={t('Chat with Pip')} tabIndex={0}>
        {messages.map(answer)}
        {isBusy && (
          <div className="ask-message ask-pip">
            <p>{t('Pip is thinking…')}</p>
          </div>
        )}
      </div>

      <div className="ask-bottom">
        {messages.length === 0 && (
          <div className="ask-first">
            {FIRST_QUESTIONS.map((id) => {
              const question = guideText(topicById(id)!.question);
              return (
                <button key={id} type="button" onClick={() => ask(question)}>
                  {question}
                </button>
              );
            })}
          </div>
        )}
        <form className="ask-box" onSubmit={submit}>
          <input
            ref={input}
            value={text}
            maxLength={MAX_QUESTION}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('Ask about DeskPilot')}
            aria-label={t('Ask about DeskPilot')}
            autoComplete="off"
          />
          <button type="submit" disabled={isBusy || !text.trim()}>
            {t('Ask')}
          </button>
        </form>
        <p className="ask-privacy">
          {isOnline
            ? t('Pip can be wrong. Your question and the last messages are sent to Pip’s service. Files, apps and history are not.')
            : t('Pip answers from the guide on this PC. Nothing is sent.')}
        </p>
      </div>
    </div>
  );
}
