import { useEffect, useMemo, useRef, useState } from 'react';
import { formatLocale, t } from '../lib/i18n';
import { deskpilotApi, IpcError, type LaunchHistoryEntryDto } from '../lib/ipc';
import { drawSvg } from '../lib/svgToCanvas';
import { Dialog } from './Dialog';
import { PipPlane } from './PipPlane';
import { getPilotRank, rankName } from './pipRules';
import { getWeekStats } from './weekStats';

const SIZE = { width: 1080, height: 1000 };

interface CardText {
  flights: string;
  flightsLabel: string;
  facts: [string, string][];
  footer: string;
}

/** Largest font size, up to `size`, at which `text` fits in `width`. */
function fitFont(context: CanvasRenderingContext2D, text: string, size: number, width: number): void {
  for (let px = size; ; px -= 2) {
    context.font = `700 ${px}px "Manrope Variable", sans-serif`;
    if (px <= 20 || context.measureText(text).width <= width) return;
  }
}

function drawCard(canvas: HTMLCanvasElement, pip: SVGSVGElement, text: CardText): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const { width, height } = SIZE;
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#1b5bc4');
  sky.addColorStop(1, '#6fb1f0');
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  drawSvg(context, pip, width / 2 - 165, 100, 330);
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.font = '800 190px "Manrope Variable", sans-serif';
  context.fillText(text.flights, width / 2, 520);
  context.font = '500 42px "Inter Variable", sans-serif';
  context.fillText(text.flightsLabel, width / 2, 585);
  text.facts.forEach(([value, label], i) => {
    const x = width * (0.2 + 0.3 * i);
    fitFont(context, value, 46, 290);
    context.fillText(value, x, 710);
    context.font = '500 30px "Inter Variable", sans-serif';
    context.fillText(label, x, 756);
  });
  context.globalAlpha = 0.35;
  context.fillRect(80, 820, width - 160, 2);
  context.globalAlpha = 1;
  context.font = '600 30px "Inter Variable", sans-serif';
  context.fillText(text.footer, width / 2, 895);
}

interface WeekCardProps {
  history: LaunchHistoryEntryDto[];
  now: Date;
  onClose: () => void;
}

/** The user's week as one picture to copy or save. Nothing is sent anywhere. */
export function WeekCard({ history, now, onClose }: WeekCardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pipRef = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  // Home redraws often; the card stays as it was when it was opened.
  const [openedAt] = useState(now);
  const text = useMemo<CardText>(() => {
    const { flights, busiestDay, mostOpened } = getWeekStats(history, openedAt);
    const day = busiestDay?.toLocaleDateString(formatLocale(), { weekday: 'long' }) ?? '—';
    const total = history.reduce((sum, e) => sum + e.launchCount, 0);
    return {
      flights: String(flights),
      flightsLabel: flights === 1 ? t('flight this week') : t('flights this week'),
      facts: [
        [day.charAt(0).toUpperCase() + day.slice(1), t('busiest day')],
        [mostOpened ?? '—', t('most opened')],
        [rankName(getPilotRank(total).level), t('rank')],
      ],
      footer: t('Made with DeskPilot. Free for Windows.'),
    };
  }, [history, openedAt]);

  useEffect(() => {
    let isCurrent = true;
    const draw = () => {
      const pip = pipRef.current?.querySelector('svg');
      if (isCurrent && canvasRef.current && pip) drawCard(canvasRef.current, pip, text);
    };
    const fonts = ['800 190px "Manrope Variable"', '500 42px "Inter Variable"'];
    Promise.all(fonts.map((font) => document.fonts?.load(font))).then(draw, draw);
    return () => {
      isCurrent = false;
    };
  }, [text]);

  const use = (action: (png: Blob) => Promise<string | null>) => {
    setMessage(null);
    canvasRef.current?.toBlob((png) => {
      if (!png) return;
      action(png)
        .then((done) => done && setMessage({ text: done }))
        .catch((err) => setMessage({ text: IpcError.fromResponse(err).message, isError: true }));
    }, 'image/png');
  };

  const { flights, flightsLabel, facts } = text;
  return (
    <Dialog title={t('My week')} onClose={onClose}>
      <canvas
        ref={canvasRef}
        className="week-picture"
        {...SIZE}
        role="img"
        aria-label={[`${flights} ${flightsLabel}`, ...facts.map(([value, label]) => `${label}: ${value}`)].join(', ')}
      />
      <div ref={pipRef} hidden>
        <PipPlane mood="calm" />
      </div>
      <div className="week-buttons">
        <button
          type="button"
          className="settings-button primary"
          onClick={() => use((png) => deskpilotApi.copyPicture(png).then(() => t('Copied. Paste it anywhere.')))}
        >
          {t('Copy picture')}
        </button>
        <button
          type="button"
          className="settings-button"
          onClick={() =>
            use((png) => deskpilotApi.savePicture(png, 'My week with DeskPilot.png').then((saved) => (saved ? t('Saved.') : null)))
          }
        >
          {t('Save')}
        </button>
      </div>
      {message && (
        <p className={message.isError ? 'dialog-error' : 'settings-note'} role={message.isError ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
    </Dialog>
  );
}
