import { useEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import { pickedColors, rememberColor } from '../lib/pickedColors';
import { hexColor, type Point } from './marks';
import { ScreenCanvas } from './ScreenCanvas';
import type { ScreenToolProps } from './ScreenWindow';

/** Pixels of the screen across the magnifier; odd, so that one is in the middle. */
const SHOWN = 15;
const LOUPE = 180;

export function ColorPicker({ screen, scale, onClose, onError }: ScreenToolProps) {
  const [at, setAt] = useState<Point>(() => [Math.floor(screen.width / 2), Math.floor(screen.height / 2)]);
  const [color, setColor] = useState('#000000');
  const [last] = useState(pickedColors);
  const loupeRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = loupeRef.current?.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    const [x, y] = at;
    const half = (SHOWN - 1) / 2;
    context.fillStyle = '#000000';
    context.fillRect(0, 0, SHOWN, SHOWN);
    context.drawImage(screen, x - half, y - half, SHOWN, SHOWN, 0, 0, SHOWN, SHOWN);
    setColor(hexColor(context.getImageData(half, half, 1, 1).data));
  }, [at, screen]);

  const copy = (value: string) =>
    navigator.clipboard.writeText(value).then(() => {
      rememberColor(value);
      onClose();
    }, onError);

  const move = ([x, y]: Point) =>
    setAt([Math.min(screen.width - 1, Math.max(0, Math.floor(x))), Math.min(screen.height - 1, Math.max(0, Math.floor(y)))]);

  // The arrow keys go one pixel at a time.
  useEffect(() => {
    const steps: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const onKeyDown = (e: KeyboardEvent) => {
      const step = steps[e.key];
      if (step) move([at[0] + step[0], at[1] + step[1]]);
      else if (e.key === 'Enter' && !e.repeat) void copy(color);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const [left, top] = [(at[0] + 0.5) / scale, (at[1] + 0.5) / scale];
  const isNearRight = left > window.innerWidth - 330;
  const listIsUp = top > window.innerHeight - 220;
  return (
    <>
      <div
        className="screen-pick"
        onPointerMove={(e) => move([e.clientX * scale, e.clientY * scale])}
        onClick={() => void copy(color)}
      >
        <ScreenCanvas screen={screen} />
        <div className="screen-loupe" style={{ left: left - LOUPE / 2, top: top - LOUPE / 2, width: LOUPE, height: LOUPE }}>
          <canvas ref={loupeRef} width={SHOWN} height={SHOWN} aria-hidden="true" />
        </div>
        <div className={`screen-color ${isNearRight ? 'left' : ''}`} style={{ left, top }}>
          <i style={{ backgroundColor: color }} />
          <div>
            <strong>{color}</strong>
            <span>{t('Click to copy')}</span>
          </div>
        </div>
      </div>
      {last.length > 0 && (
        <div className={`screen-bar ${listIsUp ? 'up' : ''}`} role="group" aria-label={t('Last colours')}>
          <span>{t('Last colours')}</span>
          {last.map((c) => (
            <button key={c} type="button" className="screen-swatch" style={{ backgroundColor: c }} aria-label={t('Copy {0}', c)} title={c} onClick={() => void copy(c)} />
          ))}
        </div>
      )}
    </>
  );
}
