import { useEffect, useRef } from 'react';
import { drawMark, type Area, type Mark } from './marks';

interface ScreenCanvasProps {
  screen: ImageBitmap;
  /** Everything around this area is dimmed; null dims the whole screen. */
  area?: Area | null;
  marks?: Mark[];
}

/** The copied screen, at the size of the screen. */
export function ScreenCanvas({ screen, area, marks }: ScreenCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const context = ref.current?.getContext('2d');
      if (!context) return;
      const { width, height } = screen;
      context.drawImage(screen, 0, 0);
      if (area === undefined) return;
      context.save();
      if (area) {
        context.beginPath();
        context.rect(area.x, area.y, area.width, area.height);
        context.clip();
        marks?.forEach((mark) => drawMark(context, mark));
      }
      context.restore();
      context.beginPath();
      context.rect(0, 0, width, height);
      if (area) context.rect(area.x, area.y, area.width, area.height);
      context.fillStyle = 'rgb(8 10 30 / 0.45)';
      context.fill('evenodd');
    });
    return () => cancelAnimationFrame(frame);
  }, [screen, area, marks]);
  return <canvas ref={ref} className="screen-canvas" width={screen.width} height={screen.height} aria-hidden="true" />;
}
