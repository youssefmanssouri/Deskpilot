import { useCallback, useEffect, useState } from 'react';
import { applyAppearance } from '../lib/appearance';
import { applyLanguage, t, useLanguage } from '../lib/i18n';
import { deskpilotApi, IpcError, type ScreenTool } from '../lib/ipc';
import { ColorPicker } from './ColorPicker';
import { ScreenshotEditor } from './ScreenshotEditor';
import { TextPicker } from './TextPicker';
import './ScreenWindow.css';

/** How long the message about copied text stays. */
export const DONE_MS = 4000;

export interface ScreenToolProps {
  screen: ImageBitmap;
  /** Pixels of the screen for each pixel of this page. */
  scale: number;
  onClose: () => void;
  onError: (err: unknown) => void;
}

const toolOf = (search: string): ScreenTool => {
  const tool = new URLSearchParams(search).get('tool');
  return tool === 'color' || tool === 'text' ? tool : 'screenshot';
};

/** Covers one screen with a copy of it, to pick something from. Esc closes it. */
export function ScreenWindow() {
  useLanguage();
  const [tool] = useState(() => toolOf(window.location.search));
  const [screen, setScreen] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const close = useCallback(() => void deskpilotApi.closeScreenTool().catch(() => {}), []);

  useEffect(() => {
    let isCurrent = true;
    deskpilotApi
      .getSettings()
      .then((s) => {
        if (!s) return;
        applyAppearance(s);
        applyLanguage(s.language);
      })
      .catch(() => {});
    deskpilotApi
      .getScreenCopy()
      .then((file) => (file ? createImageBitmap(file) : Promise.reject(new Error('empty'))))
      .then((bitmap) => isCurrent && setScreen(bitmap))
      .catch(close);
    return () => {
      isCurrent = false;
    };
  }, [close]);

  useEffect(() => {
    if (!screen) return;
    const measure = () => setScale(screen.width / Math.max(1, window.innerWidth));
    measure();
    window.addEventListener('resize', measure);
    void deskpilotApi.showScreenTool().catch(() => {});
    return () => window.removeEventListener('resize', measure);
  }, [screen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(close, DONE_MS);
    return () => clearTimeout(timer);
  }, [copied, close]);

  if (copied !== null) {
    return (
      <main className="screen-done" onClick={close}>
        <span className={`screen-done-mark ${copied ? '' : 'none'}`} aria-hidden="true">
          {copied ? '✓' : '?'}
        </span>
        <div role="status">
          <strong>{copied ? t('Copied') : t('No text found')}</strong>
          <p>{copied || t('Try again with a bigger area around the text.')}</p>
        </div>
      </main>
    );
  }
  if (!screen) return null;
  const props: ScreenToolProps = {
    screen,
    scale,
    onClose: close,
    onError: (err) => setError(IpcError.fromResponse(err).message),
  };
  return (
    <main className="screen-window">
      {tool === 'color' ? (
        <ColorPicker {...props} />
      ) : tool === 'text' ? (
        <TextPicker
          {...props}
          onCopied={(text) => {
            setCopied(text);
            void deskpilotApi.shrinkScreenTool().catch(() => {});
          }}
        />
      ) : (
        <ScreenshotEditor {...props} />
      )}
      {error && (
        <p className="screen-message screen-error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
