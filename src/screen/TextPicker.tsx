import { useState } from 'react';
import { t } from '../lib/i18n';
import { deskpilotApi } from '../lib/ipc';
import { areaBetween, cutOut, isClick, type Point } from './marks';
import { ScreenCanvas } from './ScreenCanvas';
import type { ScreenToolProps } from './ScreenWindow';

/** Small letters are read much better at twice their size. */
const ZOOM = 2;
/** Longest side that Windows can always read. */
const LONGEST = 2600;

export function TextPicker({ screen, scale, onError, onCopied }: ScreenToolProps & { onCopied: (text: string) => void }) {
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null);
  const [isReading, setIsReading] = useState(false);
  const area = drag && areaBetween(drag.from, drag.to, screen);
  const at = (e: React.PointerEvent): Point => [e.clientX * scale, e.clientY * scale];

  const read = async () => {
    if (!area) return;
    const chosen = isClick(area, scale) ? { x: 0, y: 0, width: screen.width, height: screen.height } : area;
    setIsReading(true);
    try {
      const zoom = Math.min(ZOOM, LONGEST / Math.max(chosen.width, chosen.height));
      onCopied(await deskpilotApi.copyTextFromPicture(await cutOut(screen, screen, chosen, [], zoom)));
    } catch (err) {
      setDrag(null);
      onError(err);
    } finally {
      setIsReading(false);
    }
  };

  return (
    <div
      className="screen-area"
      onPointerDown={(e) => {
        if (isReading || e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDrag({ from: at(e), to: at(e) });
      }}
      onPointerMove={(e) => !isReading && e.buttons === 1 && drag && setDrag({ ...drag, to: at(e) })}
      onPointerUp={() => !isReading && void read()}
    >
      <ScreenCanvas screen={screen} area={area && !isClick(area, scale) ? area : null} />
      <p className="screen-message" role="status">
        {isReading ? t('Reading the text…') : t('Draw a box around the text you want to copy. Esc cancels.')}
      </p>
    </div>
  );
}
